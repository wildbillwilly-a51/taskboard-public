"use client";

import type { FolioPlacementConsent } from "@/lib/folio-model";
import { FeatureDialog } from "./folio-dialog";

export type FolioPlacementConfirmation = {
  audience: FolioPlacementConsent;
  boardTitle?: string;
  location: string;
  returnFocus: () => HTMLElement | null;
  commit: () => void;
};

export function FolioPlacementConfirm({ confirmation, onClose }: {
  confirmation: FolioPlacementConfirmation;
  onClose: () => void;
}) {
  const { audience, boardTitle, location, returnFocus, commit } = confirmation;
  return (
    <FeatureDialog
      title={`Add to ${location}?`}
      onClose={onClose}
      returnFocus={returnFocus}
    >
      <p>
        {audience === "public"
          ? "Everyone signed in to Taskboard will be able to view and edit this note."
          : `People with access to ${boardTitle ?? "this board"} will also be able to read this note. Board editors can edit it.`}
      </p>
      <footer>
        <button type="button" className="ui-button ed-button" data-dialog-initial-focus onClick={onClose}>
          Cancel
        </button>
        <button type="button" className="ui-button ui-button-primary ed-button" onClick={() => {
          onClose();
          commit();
        }}>
          Add and share
        </button>
      </footer>
    </FeatureDialog>
  );
}
