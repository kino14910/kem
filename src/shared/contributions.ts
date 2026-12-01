import type {
  CaptionAction,
  CaptionContent,
} from '../../packages/client-api/index.ts';

/** Native resources owned by one plugin activation and document lifetime. */
export interface ContributionBridge {
  open(): Promise<string>;
  caption(
    scope: string,
    content: string | CaptionContent | null,
  ): Promise<void>;
  close(scope: string): Promise<void>;
  /** Preferences reported by the overlay controls of one scope. */
  onAction(
    listener: (scope: string, action: CaptionAction) => void,
  ): () => void;
}
