import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { ArrowRight, Link2, Zap } from "lucide-react";

interface BrokerChoiceDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onExistingAccounts: () => void;
}

/**
 * Popup that appears when any CTA button on the landing page is clicked.
 * Directs the user to sign in with existing broker accounts.
 */
export function BrokerChoiceDialog({
  open,
  onOpenChange,
  onExistingAccounts,
}: BrokerChoiceDialogProps) {
  const handleOpenChange = (v: boolean) => {
    onOpenChange(v);
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Zap className="size-5 text-amber-400" />
            How would you like to trade?
          </DialogTitle>
          <DialogDescription>
            Connect to an existing broker account and start trading immediately.
          </DialogDescription>
        </DialogHeader>

        <div className="py-2">
          <div className="flex w-full items-start gap-3 rounded-xl border border-amber-400/60 bg-amber-400/10 p-4 shadow-[0_0_20px_-6px] shadow-amber-400/30">
            <div className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg bg-amber-400/20 text-amber-300">
              <Link2 className="size-4" />
            </div>
            <div>
              <p className="text-sm font-bold">Trade with existing accounts</p>
              <p className="mt-0.5 text-xs text-muted-foreground">
                Connect to broker accounts you already have. Sign in with your
                credentials and start trading immediately.
              </p>
            </div>
          </div>
        </div>

        <DialogFooter>
          <Button
            variant="outline"
            onClick={() => handleOpenChange(false)}
            className="rounded-lg"
          >
            Cancel
          </Button>
          <Button
            onClick={onExistingAccounts}
            className="rounded-lg"
          >
            <ArrowRight className="mr-2 size-4" /> Continue
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
