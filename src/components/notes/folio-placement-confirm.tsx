"use client";

import { FeatureDialog } from "./folio-dialog";

export type FolioPlacementConfirmation = {
  add: boolean;
  location: string;
  trigger: HTMLElement;
  commit: () => void;
};

export function FolioPlacementConfirm({ confirmation, onClose }: {
  confirmation: FolioPlacementConfirmation;
  onClose: () => void;
}) {
  const { add, location, trigger, commit } = confirmation;
  return (
    <FeatureDialog
      title={add ? `Show in ${location}?` : `Remove from ${location}?`}
      onClose={onClose}
      returnFocus={trigger}
    >
      <p>
        {add
          ? "Everyone signed in to Taskboard will be able to view and edit this note."
          : "The note will go to Unconnected, where everyone signed in to Taskboard can view and edit it."}
      </p>
      <footer>
        <button type="button" className="ui-button ed-button" data-dialog-initial-focus onClick={onClose}>
          Cancel
        </button>
        <button type="button" className="ui-button ui-button-primary ed-button" onClick={() => {
          onClose();
          commit();
        }}>
          {add ? "Show and share" : "Remove and share"}
        </button>
      </footer>
    </FeatureDialog>
  );
}
