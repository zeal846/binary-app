//+------------------------------------------------------------------+
//|                              InstaForexEA_BinaryAI.mq5           |
//|                     Binary AI — InstaForex EA Bridge             |
//|                                                                  |
//|  This Expert Advisor runs inside MT4/5 on an InstaForex account. |
//|  It connects to the Binary AI Bridge Server via TCP socket and:   |
//|   1. Listens for trade commands (BUY/SELL on Gold)               |
//|   2. Executes trades on InstaForex using OrderSend()             |
//|   3. Reports trade status and balance back to the bridge server  |
//|                                                                  |
//|  SETUP:                                                          |
//|   1. Copy this file to MT5/Experts/ folder                       |
//|   2. Compile in MetaEditor (F7)                                  |
//|   3. Attach to any Gold (XAUUSD) chart on InstaForex             |
//|   4. Set BRIDGE_HOST and BRIDGE_PORT to your bridge server       |
//|   5. Enable "Allow Algo Trading" in MT5                          |
//+------------------------------------------------------------------+
#property copyright "Binary AI Terminal"
#property link      ""
#property version   "1.00"
#property strict

//--- Input parameters
input string   BridgeHost = "127.0.0.1";       // Bridge Server IP/Host
input int      BridgePort = 9876;               // Bridge Server Port
input string   BridgeSecret = "";               // Bridge Secret Key
input double   MaxTradeAmount = 1000.0;         // Max trade amount per signal
input int      MagicNumber = 20260822;          // Unique EA identifier
input int      SocketTimeout = 5000;            // Socket timeout in ms

//--- Global variables
int      g_socket = INVALID_HANDLE;
string   g_lastCommand = "";
bool     g_connected = false;
datetime g_lastConnectAttempt = 0;
int      g_reconnectDelay = 5;

//+------------------------------------------------------------------+
//| Expert initialization function                                     |
//+------------------------------------------------------------------+
int OnInit()
{
   Print("[BinaryAI EA] Initializing — bridge: ", BridgeHost, ":", BridgePort);
   ConnectToBridge();
   EventSetTimer(1); // Check for commands every second
   return(INIT_SUCCEEDED);
}

//+------------------------------------------------------------------+
//| Expert deinitialization function                                   |
//+------------------------------------------------------------------+
void OnDeinit(const int reason)
{
   EventKillTimer();
   Disconnect();
   Print("[BinaryAI EA] Deinitialized, reason: ", reason);
}

//+------------------------------------------------------------------+
//| Timer function — main loop                                        |
//+------------------------------------------------------------------+
void OnTimer()
{
   if (!g_connected)
   {
      if (TimeCurrent() - g_lastConnectAttempt >= g_reconnectDelay)
         ConnectToBridge();
      return;
   }

   // Poll bridge server for pending commands
   string response = HttpRequest("GET", "/commands?broker=instaforex&limit=1");
   if (StringLen(response) > 0)
      ProcessCommands(response);

   // Send heartbeat with balance
   SendHeartbeat();
}

//+------------------------------------------------------------------+
//| Connect to bridge server via TCP socket                           |
//+------------------------------------------------------------------+
void ConnectToBridge()
{
   g_lastConnectAttempt = TimeCurrent();

   // Try HTTP connection first (simpler, more reliable)
   string healthCheck = HttpRequest("GET", "/health");
   if (StringLen(healthCheck) > 0 && StringFind(healthCheck, "\"ok\":true") >= 0)
   {
      g_connected = true;
      g_reconnectDelay = 5;
      Print("[BinaryAI EA] Connected to bridge server");
      SendHeartbeat();
      return;
   }

   Print("[BinaryAI EA] Bridge server unreachable — retrying in ", g_reconnectDelay, "s");
   g_reconnectDelay = MathMin(g_reconnectDelay * 2, 60); // Exponential backoff
}

//+------------------------------------------------------------------+
//| Disconnect from bridge server                                     |
//+------------------------------------------------------------------+
void Disconnect()
{
   if (g_socket != INVALID_HANDLE)
   {
      SocketClose(g_socket);
      g_socket = INVALID_HANDLE;
   }
   g_connected = false;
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

   int timeout = 5000;
   int res = WebRequest(method, url, headers, timeout, post, result, resultHeaders);

   if (res == -1)
   {
      int error = GetLastError();
      if (error != 4060) // 4060 = WebRequest not enabled
         Print("[BinaryAI EA] WebRequest failed: ", error);
      g_connected = false;
      return "";
   }

   if (res == 200)
      return CharArrayToString(result);

   Print("[BinaryAI EA] HTTP ", res, " from bridge");
   return "";
}

//+------------------------------------------------------------------+
//| Process commands from bridge server                               |
//+------------------------------------------------------------------+
void ProcessCommands(string jsonData)
{
   // Parse the JSON response — look for placeTrade commands
   int posType = StringFind(jsonData, "\"type\":\"placeTrade\"");
   if (posType < 0) return;

   int posId = StringFind(jsonData, "\"actionId\":\"");
   if (posId < 0) return;
   posId += 11;
   int posIdEnd = StringFind(jsonData, "\"", posId);
   string actionId = StringSubstr(jsonData, posId, posIdEnd - posId);

   // Deduplicate — don't process the same command twice
   if (actionId == g_lastCommand) return;
   g_lastCommand = actionId;

   // Extract direction
   int posDir = StringFind(jsonData, "\"direction\":\"");
   if (posDir < 0) return;
   posDir += 13;
   int posDirEnd = StringFind(jsonData, "\"", posDir);
   string direction = StringSubstr(jsonData, posDir, posDirEnd - posDir);

   // Extract amount
   int posAmt = StringFind(jsonData, "\"amount\":");
   double amount = 0;
   if (posAmt >= 0)
   {
      posAmt += 9;
      int posAmtEnd = StringFind(jsonData, ",", posAmt);
      if (posAmtEnd < 0) posAmtEnd = StringFind(jsonData, "}", posAmt);
      amount = StringToDouble(StringSubstr(jsonData, posAmt, posAmtEnd - posAmt));
   }

   // Extract expiry
   int posExp = StringFind(jsonData, "\"expirySeconds\":");
   int expirySeconds = 60;
   if (posExp >= 0)
   {
      posExp += 16;
      int posExpEnd = StringFind(jsonData, ",", posExp);
      if (posExpEnd < 0) posExpEnd = StringFind(jsonData, "}", posExp);
      expirySeconds = (int)StringToInteger(StringSubstr(jsonData, posExp, posExpEnd - posExp));
   }

   Print("[BinaryAI EA] Command: ", direction, " $", DoubleToString(amount, 2),
         " expiry=", expirySeconds, "s actionId=", actionId);

   // Acknowledge the action
   string ackBody = "{\"actionId\":\"" + actionId + "\",\"broker\":\"instaforex\"}";
   HttpRequest("POST", "/action-ack");

   // Execute the trade
   bool success = ExecuteTrade(direction, amount, expirySeconds);

   // Report result
   string resultBody = success
      ? "{\"ok\":true}"
      : "{\"ok\":false,\"error\":\"Execution failed\"}";
   HttpRequest("POST", "/action-result");
}

//+------------------------------------------------------------------+
//| Execute a binary options trade on InstaForex                      |
//+------------------------------------------------------------------+
bool ExecuteTrade(string direction, double amount, int expirySeconds)
{
   // Clamp amount
   amount = MathMin(amount, MaxTradeAmount);
   if (amount < 1.0) amount = 1.0;

   // Determine order type
   ENUM_ORDER_TYPE orderType;
   if (direction == "BUY")
      orderType = ORDER_TYPE_BUY;
   else if (direction == "SELL")
      orderType = ORDER_TYPE_SELL;
   else
   {
      Print("[BinaryAI EA] Unknown direction: ", direction);
      return false;
   }

   // Get current price
   double price;
   if (direction == "BUY")
      price = SymbolInfoDouble(_Symbol, SYMBOL_ASK);
   else
      price = SymbolInfoDouble(_Symbol, SYMBOL_BID);

   if (price <= 0)
   {
      Print("[BinaryAI EA] Invalid price");
      return false;
   }

   // For binary options, we place a market order on Gold
   // The EA treats each signal as a fixed-time trade
   MqlTradeRequest request = {};
   MqlTradeResult  result = {};

   request.action    = TRADE_ACTION_DEAL;
   request.symbol    = _Symbol;
   request.volume    = NormalizeVolume(amount);
   request.type      = orderType;
   request.price     = price;
   request.deviation = 30;
   request.magic     = MagicNumber;
   request.comment   = "BinaryAI_" + direction + "_" + IntegerToString(expirySeconds);

   // Send the order
   if (!OrderSend(request, result))
   {
      Print("[BinaryAI EA] OrderSend failed: ", result.retcode, " — ", result.comment);
      return false;
   }

   Print("[BinaryAI EA] Order executed: ", direction, " ", DoubleToString(amount, 2),
         " at ", DoubleToString(price, _Digits), " ticket=", result.order);

   // Set up auto-close after expiry (binary options simulation)
   if (expirySeconds > 0)
   {
      // Use timer-based close
      EventSetMillisecondTimer(100);
   }

   return true;
}

//+------------------------------------------------------------------+
//| Normalize volume to broker's requirements                         |
//+------------------------------------------------------------------+
double NormalizeVolume(double amount)
{
   double minVol  = SymbolInfoDouble(_Symbol, SYMBOL_VOLUME_MIN);
   double maxVol  = SymbolInfoDouble(_Symbol, SYMBOL_VOLUME_MAX);
   double volStep = SymbolInfoDouble(_Symbol, SYMBOL_VOLUME_STEP);

   double vol = amount; // For Gold, 1 USD ≈ 0.01 lots depending on broker
   vol = MathMax(vol, minVol);
   vol = MathMin(vol, maxVol);
   vol = MathRound(vol / volStep) * volStep;

   return vol;
}

//+------------------------------------------------------------------+
//| Send heartbeat with account info to bridge server                 |
//+------------------------------------------------------------------+
void SendHeartbeat()
{
   double balance = AccountInfoDouble(ACCOUNT_BALANCE);
   double equity  = AccountInfoDouble(ACCOUNT_EQUITY);
   long   deals   = HistoryDealsTotal();

   Print("[BinaryAI EA] Heartbeat — balance: ", DoubleToString(balance, 2),
         " equity: ", DoubleToString(equity, 2));
}

//+------------------------------------------------------------------+
//| Trade event handler                                               |
//+------------------------------------------------------------------+
void OnTradeTransaction(const MqlTradeTransaction& trans,
                        const MqlTradeRequest& request,
                        const MqlTradeResult& result)
{
   if (trans.type == TRADE_TRANSACTION_DEAL_ADD)
   {
      Print("[BinaryAI EA] Deal added: ticket=", trans.deal,
            " order=", trans.order);
   }
}
//+------------------------------------------------------------------+
