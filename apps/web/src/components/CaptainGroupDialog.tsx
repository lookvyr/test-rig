import { useEffect } from "react";
import { create } from "zustand";
import { Button } from "./ui/button";
import {
  Dialog,
  DialogPopup,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "./ui/dialog";

type Choice = "alone" | "move" | null;
type Offer = { name: string; count: number; resolve: (choice: Choice) => void };
const useOffer = create<{ offer: Offer | null }>(() => ({ offer: null }));

export function askAboutCaptainGroup(name: string, count: number) {
  useOffer.getState().offer?.resolve(null);
  return new Promise<Choice>((resolve) => useOffer.setState({ offer: { name, count, resolve } }));
}

function finish(choice: Choice) {
  const { offer } = useOffer.getState();
  useOffer.setState({ offer: null });
  offer?.resolve(choice);
}

export function CaptainGroupDialog() {
  const offer = useOffer((state) => state.offer);
  useEffect(() => () => finish(null), []);
  if (!offer) return null;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) finish(null);
      }}
    >
      <DialogPopup className="max-w-md">
        <DialogHeader>
          <DialogTitle>Move the rest of the group too?</DialogTitle>
          <DialogDescription>
            This thread will become a captain. It can take over{" "}
            {offer.count === 1 ? "the other thread" : "the other " + offer.count + " threads"} in “
            {offer.name}”.
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="ghost" onClick={() => finish(null)}>
            Cancel
          </Button>
          <Button variant="outline" onClick={() => finish("alone")}>
            Only this thread
          </Button>
          <Button onClick={() => finish("move")}>
            {offer.count === 1 ? "Move thread" : "Move threads"}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
