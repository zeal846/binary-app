//+------------------------------------------------------------------+
//|                     InstaForexEA_BinaryAI_MQL4.mq4               |
//|                     Binary AI — InstaForex EA Bridge (MQL4)       |
//|                                                                  |
//|  This Expert Advisor runs inside MT4 on an InstaForex account.   |
//|  It connects to the Binary AI Bridge Server via HTTP and:         |
//|   1. Polls for trade commands (BUY/SELL on Gold)                 |
//|   2. Executes trades on InstaForex using OrderSend()             |
//|   3. Reports trade status and balance back to the bridge server  |
//|                                                                  |
//|  SETUP:                                                          |
//|   1. Copy this file to MT4/Experts/ folder                       |
//|   2. Compile in MetaEditor (F7)                                  |
//|   3. Attach to any Gold (XAUUSD) chart on InstaForex             |
//|   4. Set BRIDGE_HOST and BRIDGE_PORT to your bridge server       |
//|   5. Enable "Allow live trading" in MT4                          |
//+------------------------------------------------------------------+
#property copyright "Binary AI Terminal"
#property link      ""
#property version   "1.00"
#property strict

//--- Input parameters
extern string   BridgeHost   = "127.0.0.1";      // Bridge Server IP/Host
extern int      BridgePort   = 9876;              // Bridge Server Port
extern string   BridgeSecret = "";                // Bridge Secret Key
extern double   MaxTradeAmount = 1000.0;          // Max trade amount per signal
extern int      MagicNumber  = 20260822;          // Unique EA identifier
extern int      PollInterval = 1000;              // Poll interval in ms
extern bool     EnableLogging = true;             // Enable detailed logging

//--- Global variables
int      g_lastOrderTicket = -1;
bool     g_connected = false;
datetime g_lastConnectAttempt = 0;
int      g_reconnectDelay = 5;
string   g_lastProcessedActionId = "";
string   g_lastTradeActionId = "";

//+------------------------------------------------------------------+
//| Expert initialization function                                     |
//+------------------------------------------------------------------+
int OnInit()
{
   if (EnableLogging)
      Print("[BinaryAI MQL4] Initializing — bridge: ", BridgeHost, ":", BridgePort);

   ConnectToBridge();
   EventSetMillisecondTimer(PollInterval);
   return(INIT_SUCCEEDED);
}

//+------------------------------------------------------------------+
//| Expert deinitialization function                                   |
//+------------------------------------------------------------------+
void OnDeinit(const int reason)
{
   EventKillTimer();
   if (EnableLogging)
      Print("[BinaryAI MQL4] Deinitialized, reason: ", reason);
}

//+------------------------------------------------------------------+
//| Timer function — main polling loop                                |
//+------------------------------------------------------------------+
void OnTimer()
{
   if (!g_connected)
   {
      if (TimeCurrent() - g_lastConnectAttempt >= g_reconnectDelay)
         ConnectToBridge();
      return;
   }

   // 1. Poll bridge server for pending trade commands
   string commandsResponse = HttpRequest("GET", "/commands?broker=instaforex&limit=3");
   if (StringLen(commandsResponse) > 0)
      ProcessCommands(commandsResponse);

   // 2. Send periodic heartbeat with balance
   static datetime lastHeartbeat = 0;
   if (TimeCurrent() - lastHeartbeat >= 5)
   {
      SendHeartbeat();
      lastHeartbeat = TimeCurrent();
   }

   // 3. Monitor open trade for expiry-based closure
   MonitorOpenTrades();
}

//+------------------------------------------------------------------+
//| Connect to bridge server via HTTP health check                    |
//+------------------------------------------------------------------+
void ConnectToBridge()
{
   g_lastConnectAttempt = TimeCurrent();

   string url = "http://" + BridgeHost + ":" + IntegerToString(BridgePort) + "/health";

   char   headers[];
   char   result[];
   string resultHeaders;

   string authHeader = "";
   if (StringLen(BridgeSecret) > 0)
      authHeader = "X-Bridge-Secret: " + BridgeSecret;

   ArrayResize(headers, 1);
   headers[0] = "Content-Type: application/json";

   if (StringLen(BridgeSecret) > 0)
   {
      ArrayResize(headers, 2);
      headers[1] = authHeader;
   }

   int res = WebRequest("GET", url, headers, 5000, NULL, result, resultHeaders);

   if (res == 200)
   {
      string body = CharArrayToString(result);
      if (StringFind(body, "\"ok\":true") >= 0)
      {
         g_connected = true;
         g_reconnectDelay = 5;
         if (EnableLogging)
            Print("[BinaryAI MQL4] Connected to bridge server");
         SendHeartbeat();
         return;
      }
   }

   if (res == -1 && GetLastError() == 4060)
   {
      Print("[BinaryAI MQL4] ERROR: WebRequest not enabled in MT4. Go to Tools → Options → Expert Advisors → Allow WebRequest for: http://",
            BridgeHost, ":", BridgePort);
   }

   if (EnableLogging)
      Print("[BinaryAI MQL4] Bridge unreachable (HTTP ", res, ") — retrying in ", g_reconnectDelay, "s");

   g_reconnectDelay = MathMin(g_reconnectDelay * 2, 60);
}

//+------------------------------------------------------------------+
//| HTTP request to bridge server                                     |
//+------------------------------------------------------------------+
string HttpRequest(string method, string path)
{
   string url = "http://" + BridgeHost + ":" + IntegerToString(BridgePort) + path;

   char   headers[];
   char   post[];
   char   result[];
   string resultHeaders;

   ArrayResize(headers, 1);
   headers[0] = "Content-Type: application/json";

   if (StringLen(BridgeSecret) > 0)
   {
      ArrayResize(headers, 2);
      headers[1] = "X-Bridge-Secret: " + BridgeSecret;
   }

   int res = WebRequest(method, url, headers, 5000, post, result, resultHeaders);

   if (res == -1)
   {
      int error = GetLastError();
      if (error != 4060)
         Print("[BinaryAI MQL4] WebRequest failed: ", error);
      g_connected = false;
      return "";
   }

   if (res == 200)
      return CharArrayToString(result);

   if (EnableLogging)
      Print("[BinaryAI MQL4] HTTP ", res, " from bridge on ", path);

   return "";
}

//+------------------------------------------------------------------+
//| HTTP POST request to bridge server                                |
//+------------------------------------------------------------------+
string HttpPost(string path, string body)
{
   string url = "http://" + BridgeHost + ":" + IntegerToString(BridgePort) + path;

   char   headers[];
   char   post[];
   char   result[];
   string resultHeaders;

   ArrayResize(headers, 1);
   headers[0] = "Content-Type: application/json";

   if (StringLen(BridgeSecret) > 0)
   {
      ArrayResize(headers, 2);
      headers[1] = "X-Bridge-Secret: " + BridgeSecret;
   }

   StringToCharArray(body, post, 0, StringLen(body));
   ArrayResize(post, ArraySize(post) - 1); // Remove null terminator

   int res = WebRequest("POST", url, headers, 5000, post, result, resultHeaders);

   if (res >= 200 && res < 300)
      return CharArrayToString(result);

   return "";
}

//+------------------------------------------------------------------+
//| Process trade commands from bridge server                         |
//+------------------------------------------------------------------+
void ProcessCommands(string jsonData)
{
   // Simple JSON parsing for MQL4 (no native JSON library)
   // Look for placeTrade commands
   int posType = StringFind(jsonData, "\"type\":\"placeTrade\"");
   if (posType < 0) return;

   // Extract actionId
   string actionId = ExtractJsonString(jsonData, "actionId");
   if (StringLen(actionId) == 0) return;

   // Skip already-processed commands
   if (actionId == g_lastProcessedActionId) return;
   g_lastProcessedActionId = actionId;

   // Extract direction
   string direction = ExtractJsonString(jsonData, "direction");
   if (direction != "BUY" && direction != "SELL") return;

   // Extract amount
   double amount = ExtractJsonDouble(jsonData, "amount");
   if (amount < 1.0) amount = 1.0;
   amount = MathMin(amount, MaxTradeAmount);

   // Extract expiry
   int expirySeconds = (int)ExtractJsonDouble(jsonData, "expirySeconds");
   if (expirySeconds <= 0) expirySeconds = 60;

   // Extract payout
   double payoutPct = ExtractJsonDouble(jsonData, "payoutPct");

   if (EnableLogging)
      Print("[BinaryAI MQL4] Trade command: ", direction, " $", DoubleToStr(amount, 2),
            " expiry=", expirySeconds, "s payout=", DoubleToStr(payoutPct, 1),
            "% actionId=", actionId);

   // Acknowledge the action
   string ackBody = "{\"actionId\":\"" + actionId + "\",\"broker\":\"instaforex\"}";
   HttpPost("/action-ack", ackBody);

   // Execute the trade
   bool success = ExecuteTrade(direction, amount, expirySeconds, actionId);

   // Report result
   string resultBody;
   if (success)
      resultBody = "{\"ok\":true}";
   else
      resultBody = "{\"ok\":false,\"error\":\"MQL4 Execution failed\"}";

   HttpPost("/action-result", resultBody);
}

//+------------------------------------------------------------------+
//| Execute a trade on InstaForex                                     |
//+------------------------------------------------------------------+
bool ExecuteTrade(string direction, double amount, int expirySeconds, string actionId)
{
   // Determine order type
   int orderType;
   double price;

   if (direction == "BUY")
   {
      orderType = OP_BUY;
      price = MarketInfo(Symbol(), MODE_ASK);
   }
   else if (direction == "SELL")
   {
      orderType = OP_SELL;
      price = MarketInfo(Symbol(), MODE_BID);
   }
   else
   {
      if (EnableLogging)
         Print("[BinaryAI MQL4] Unknown direction: ", direction);
      return false;
   }

   if (price <= 0)
   {
      if (EnableLogging)
         Print("[BinaryAI MQL4] Invalid price: ", price);
      return false;
   }

   // Normalize volume
   double lotSize = NormalizeLots(amount);

   // Build comment for tracking
   string comment = "BinaryAI_" + direction + "_" + IntegerToString(expirySeconds) + "s";

   // Place the order
   int ticket = OrderSend(
      Symbol(),
      orderType,
      lotSize,
      NormalizeDouble(price, Digits),
      30,              // Slippage
      0,               // Stop Loss
      0,               // Take Profit
      comment,
      MagicNumber,
      0,               // No expiration
      direction == "BUY" ? clrGreen : clrRed
   );

   if (ticket < 0)
   {
      int error = GetLastError();
      Print("[BinaryAI MQL4] OrderSend FAILED: error ", error, " — ", ErrorDescription(error));
      return false;
   }

   g_lastOrderTicket = ticket;
   g_lastTradeActionId = actionId;

   if (EnableLogging)
      Print("[BinaryAI MQL4] Order placed: ticket=", ticket,
            " ", direction, " ", DoubleToStr(lotSize, 2), " lots",
            " at ", DoubleToStr(price, Digits));

   // Store expiry info for monitoring
   GlobalVariableSet("BinaryAI_Expiry_" + IntegerToString(ticket),
                     TimeCurrent() + expirySeconds);
   GlobalVariableSet("BinaryAI_ExpiryActionId_" + IntegerToString(ticket),
                     amount); // Store amount for close calculation

   return true;
}

//+------------------------------------------------------------------+
//| Normalize lot size to broker requirements                         |
//+------------------------------------------------------------------+
double NormalizeLots(double amount)
{
   double minLot  = MarketInfo(Symbol(), MODE_MINLOT);
   double maxLot  = MarketInfo(Symbol(), MODE_MAXLOT);
   double lotStep = MarketInfo(Symbol(), MODE_LOTSTEP);

   // Convert USD amount to lots — rough estimate for Gold
   // InstaForex Gold: 1 lot ≈ 100 oz, price ~$2300, so $1 ≈ 0.00004 lots
   // Simplified: use min lot as baseline and scale by amount
   double lots = minLot;

   if (lotStep > 0)
   {
      lots = MathRound(amount / 100.0 / lotStep) * lotStep; // $100 ≈ 1 lot-step worth
   }

   if (lots < minLot) lots = minLot;
   if (lots > maxLot) lots = maxLot;

   return lots;
}

//+------------------------------------------------------------------+
//| Monitor open trades for binary option expiry closure              |
//+------------------------------------------------------------------+
void MonitorOpenTrades()
{
   // Check all open orders for expiry-based closure
   for (int i = OrdersTotal() - 1; i >= 0; i--)
   {
      if (!OrderSelect(i, SELECT_BY_POS, MODE_TRADES)) continue;
      if (OrderMagicNumber() != MagicNumber) continue;
      if (OrderSymbol() != Symbol()) continue;

      int ticket = OrderTicket();
      string expiryVar = "BinaryAI_Expiry_" + IntegerToString(ticket);

      if (GlobalVariableCheck(expiryVar))
      {
         double expiryTime = GlobalVariableGet(expiryVar);
         if (TimeCurrent() >= expiryTime)
         {
            // Binary option expired — close at market
            bool closed = CloseOrder(ticket);
            if (closed)
            {
               GlobalVariableDel(expiryVar);
               string actionIdVar = "BinaryAI_ExpiryActionId_" + IntegerToString(ticket);
               if (GlobalVariableCheck(actionIdVar))
                  GlobalVariableDel(actionIdVar);

               if (EnableLogging)
                  Print("[BinaryAI MQL4] Trade expired and closed: ticket=", ticket);
            }
         }
      }
   }
}

//+------------------------------------------------------------------+
//| Close an order at market price                                    |
//+------------------------------------------------------------------+
bool CloseOrder(int ticket)
{
   if (!OrderSelect(ticket, SELECT_BY_TICKET, MODE_TRADES))
      return false;

   double closePrice;
   int    closeType;

   if (OrderType() == OP_BUY)
   {
      closePrice = MarketInfo(OrderSymbol(), MODE_BID);
      closeType = OP_SELL;
   }
   else if (OrderType() == OP_SELL)
   {
      closePrice = MarketInfo(OrderSymbol(), MODE_ASK);
      closeType = OP_BUY;
   }
   else
      return false; // Already closed or not closable

   bool result = OrderClose(
      ticket,
      OrderLots(),
      NormalizeDouble(closePrice, Digits),
      30,
      OrderType() == OP_BUY ? clrRed : clrGreen
   );

   if (!result)
   {
      int error = GetLastError();
      Print("[BinaryAI MQL4] OrderClose FAILED: ticket=", ticket, " error=", error);
   }

   return result;
}

//+------------------------------------------------------------------+
//| Send heartbeat with account balance to bridge server              |
//+------------------------------------------------------------------+
void SendHeartbeat()
{
   double balance = AccountBalance();
   double equity  = AccountEquity();

   string body = "{"
      "\"balance\":" + DoubleToStr(balance, 2) + ","
      "\"equity\":" + DoubleToStr(equity, 2) + ","
      "\"broker\":\"instaforex\","
      "\"accountType\":\"" + (AccountNumber() > 0 ? "live" : "demo") + "\","
      "\"magic\":" + IntegerToString(MagicNumber) + ","
      "\"openOrders\":" + IntegerToString(CountOpenOrders()) +
   "}";

   HttpPost("/balance-update", body);

   if (EnableLogging)
      Print("[BinaryAI MQL4] Heartbeat: balance=$", DoubleToStr(balance, 2),
            " equity=$", DoubleToStr(equity, 2),
            " open=", CountOpenOrders());
}

//+------------------------------------------------------------------+
//| Count open orders managed by this EA                              |
//+------------------------------------------------------------------+
int CountOpenOrders()
{
   int count = 0;
   for (int i = 0; i < OrdersTotal(); i++)
   {
      if (OrderSelect(i, SELECT_BY_POS, MODE_TRADES))
      {
         if (OrderMagicNumber() == MagicNumber && OrderSymbol() == Symbol())
            count++;
      }
   }
   return count;
}

//+------------------------------------------------------------------+
//| Extract a string value from JSON (simple parser for MQL4)         |
//+------------------------------------------------------------------+
string ExtractJsonString(string json, string key)
{
   string searchKey = "\"" + key + "\":\"";
   int pos = StringFind(json, searchKey);
   if (pos < 0) return "";

   int start = pos + StringLen(searchKey);
   int end = StringFind(json, "\"", start);
   if (end < 0) return "";

   return StringSubstr(json, start, end - start);
}

//+------------------------------------------------------------------+
//| Extract a numeric value from JSON (simple parser for MQL4)        |
//+------------------------------------------------------------------+
double ExtractJsonDouble(string json, string key)
{
   string searchKey = "\"" + key + "\":";
   int pos = StringFind(json, searchKey);
   if (pos < 0) return 0;

   int start = pos + StringLen(searchKey);

   // Skip whitespace
   while (start < StringLen(json) && StringGetCharacter(json, start) == ' ')
      start++;

   // Find end of number
   int end = start;
   while (end < StringLen(json))
   {
      ushort ch = StringGetCharacter(json, end);
      if ((ch >= '0' && ch <= '9') || ch == '.' || ch == '-')
         end++;
      else
         break;
   }

   if (end == start) return 0;
   return StringToDouble(StringSubstr(json, start, end - start));
}

//+------------------------------------------------------------------+
//| Error description helper for MQL4                                 |
//+------------------------------------------------------------------+
string ErrorDescription(int error)
{
   switch(error)
   {
      case 0:   return "No error";
      case 1:   return "No error, trade modified";
      case 2:   return "Common error";
      case 3:   return "Invalid trade parameters";
      case 4:   return "Trade server is busy";
      case 5:   return "Old version of client terminal";
      case 6:   return "No connection with trade server";
      case 7:   return "Not enough rights";
      case 8:   return "Too frequent requests";
      case 9:   return "Malfunctional trade operation";
      case 64:  return "Account disabled";
      case 65:  return "Invalid account";
      case 128: return "Trade timeout";
      case 129: return "Invalid price";
      case 130: return "Invalid stops";
      case 131: return "Invalid trade volume";
      case 132: return "Market is closed";
      case 133: return "Trade is disabled";
      case 134: return "Not enough money";
      case 135: return "Price changed";
      case 136: return "Off quotes";
      case 137: return "Broker is busy";
      case 138: return "Requote";
      case 139: return "Order is locked";
      case 140: return "Buy orders only allowed";
      case 141: return "Too many requests";
      case 145: return "Modification denied, order too close to market";
      case 146: return "Trade context is busy";
      case 147: return "Expirations are denied by broker";
      case 148: return "Too many open/pending orders";
      default:  return "Error " + IntegerToString(error);
   }
}
//+------------------------------------------------------------------+
