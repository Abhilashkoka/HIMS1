import { useParams, useLocation } from "wouter";
import { ProgressReviewForm } from "./components/ProgressReviewForm";

/**
 * Full-page progress-review route. The clinical form itself lives in
 * the reusable `ProgressReviewForm` component (Task #1154) so the same
 * form can be opened inline from the dashboard "Next reviews due"
 * widget. This wrapper only wires the route params to the form and
 * handles page-level navigation: a create redirects to the saved
 * review, an edit stays put, and cancel returns to the episode.
 */
export default function PhysioProgressReview() {
  const params = useParams<{ episodeId: string; reviewId?: string }>();
  const episodeId = Number(params.episodeId);
  const reviewId = params.reviewId ? Number(params.reviewId) : undefined;
  const [, setLocation] = useLocation();

  return (
    <ProgressReviewForm
      layout="page"
      episodeId={episodeId}
      reviewId={reviewId}
      onSaved={(r, isEdit) => {
        if (!isEdit) setLocation(`/physio/episodes/${episodeId}/progress/${r.id}`);
      }}
      onCancel={() => setLocation(`/physio/episodes/${episodeId}`)}
    />
  );
}
