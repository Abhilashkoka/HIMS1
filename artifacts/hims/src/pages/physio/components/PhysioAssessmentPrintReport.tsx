/**
 * PhysioAssessmentPrintReport — Task #1055.
 *
 * A print/PDF-oriented rendering of a *signed* physiotherapy
 * assessment. It is hidden on screen (`hidden print:block`) and only
 * becomes visible when the browser enters print mode (triggered by the
 * "Print / Export PDF" button on PhysioInitialAssessment, which calls
 * `window.print()` — the OS print dialog offers "Save as PDF").
 *
 * The layout is deliberately monochrome and paper-friendly: a clinic
 * header with patient / episode / date / signing physio, then each
 * clinical section in a flat, fully-expanded form (no accordions or
 * interactive controls). It reuses the read-only renders of
 * BodyChartCanvas, RomMeasurementTable and StrengthTestGrid; special
 * tests and outcome scores are summarised compactly so the printout
 * shows only what was actually recorded.
 */
import { BodyChartCanvas, type PainMarker } from "./BodyChartCanvas";
import { RomMeasurementTable, type RomEntry } from "./RomMeasurementTable";
import { StrengthTestGrid, type StrengthEntry } from "./StrengthTestGrid";
import type { SpecialTestEntry } from "./SpecialTestsPanel";
import type { OutcomeScoreEntry } from "./OutcomeScoreForm";
import type { PhysioAssessment, PhysioEpisode } from "@/lib/physio-api";

interface FormSnapshot {
  assessmentType: string;
  chiefComplaint: string;
  onsetDate: string;
  onsetType: string;
  durationWeeks: string;
  painScoreNrs: string;
  aggravatingFactors: string;
  easingFactors: string;
  previousEpisodes: boolean;
  previousPhysio: boolean;
  previousPhysioOutcome: string;
  posturalFindings: string;
  gaitFindings: string;
  clinicalImpression: string;
  physioDiagnosis: string;
  icd10Suggestion: string;
  precautions: string;
  contraindications: string;
}

export interface PhysioAssessmentPrintReportProps {
  assessment: PhysioAssessment;
  episode: PhysioEpisode | null;
  form: FormSnapshot;
  bodyChartData: PainMarker[];
  romEntries: RomEntry[];
  strengthEntries: StrengthEntry[];
  specialTests: SpecialTestEntry[];
  outcomeScores: OutcomeScoreEntry[];
  redFlags: string[];
  yellowFlags: string[];
  className?: string;
}

function formatDate(value: string | null | undefined): string {
  if (!value) return "—";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return value;
  return d.toLocaleString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function formatDateOnly(value: string | null | undefined): string {
  if (!value) return "—";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return value;
  return d.toLocaleDateString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}

const ASSESSMENT_TYPE_LABELS: Record<string, string> = {
  initial: "Initial Assessment",
  progress: "Progress Assessment",
  discharge: "Discharge Assessment",
};

function HeaderField({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="flex flex-col">
      <span className="text-[10px] uppercase tracking-wide text-zinc-500">{label}</span>
      <span className="text-sm font-medium text-zinc-900">{value || "—"}</span>
    </div>
  );
}

function PrintSection({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}) {
  return (
    <section className="mt-4 break-inside-avoid">
      <h2 className="text-xs font-bold uppercase tracking-wide text-zinc-800 border-b border-zinc-300 pb-1 mb-2">
        {title}
      </h2>
      {children}
    </section>
  );
}

function TextRow({ label, value }: { label: string; value: string | null | undefined }) {
  if (!value || !value.trim()) return null;
  return (
    <div className="text-sm mb-1">
      <span className="font-medium text-zinc-700">{label}: </span>
      <span className="text-zinc-900 whitespace-pre-wrap">{value}</span>
    </div>
  );
}

export function PhysioAssessmentPrintReport({
  assessment,
  episode,
  form,
  bodyChartData,
  romEntries,
  strengthEntries,
  specialTests,
  outcomeScores,
  redFlags,
  yellowFlags,
  className,
}: PhysioAssessmentPrintReportProps) {
  const patientLabel =
    assessment.patientName?.trim() || `Patient #${assessment.patientId}`;
  const physioLabel =
    assessment.physioName?.trim() ||
    (assessment.physioId ? `Physio #${assessment.physioId}` : "—");
  const episodeLabel =
    episode?.episodeNumber || `Episode #${assessment.episodeId}`;

  const performedTests = specialTests.filter((t) => t.result !== "not_performed");
  const recordedScores = outcomeScores.filter(
    (s) => s.rawScore !== null || (s.severity && s.severity.trim().length > 0),
  );
  const subjectiveHasContent =
    form.chiefComplaint ||
    form.onsetDate ||
    form.onsetType ||
    form.durationWeeks ||
    form.painScoreNrs ||
    form.aggravatingFactors ||
    form.easingFactors ||
    form.previousEpisodes ||
    form.previousPhysio;
  const observationHasContent = form.posturalFindings || form.gaitFindings;
  const impressionHasContent =
    form.clinicalImpression ||
    form.physioDiagnosis ||
    form.icd10Suggestion ||
    form.precautions ||
    form.contraindications;

  return (
    <div
      className={`physio-print-report bg-white text-zinc-900 p-6 ${className ?? ""}`}
      data-testid="physio-assessment-print-report"
    >
      {/* Document header */}
      <header className="border-b-2 border-zinc-800 pb-3 mb-4">
        <div className="flex items-start justify-between">
          <div>
            <h1 className="text-lg font-bold text-zinc-900">
              Physiotherapy {ASSESSMENT_TYPE_LABELS[form.assessmentType] ?? "Assessment"}
            </h1>
            <p className="text-xs text-zinc-500 mt-0.5">
              Signed clinical record — for patient file & interdepartmental use
            </p>
          </div>
          <div className="text-right text-[10px] text-zinc-500">
            Generated {formatDate(new Date().toISOString())}
          </div>
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mt-3">
          <HeaderField
            label="Patient"
            value={
              <>
                {patientLabel}
                {assessment.patientMrn ? (
                  <span className="text-zinc-500 font-normal"> (MRN {assessment.patientMrn})</span>
                ) : null}
              </>
            }
          />
          <HeaderField label="Episode" value={episodeLabel} />
          <HeaderField label="Assessment date" value={formatDateOnly(assessment.assessmentDate)} />
          <HeaderField label="Signing physiotherapist" value={physioLabel} />
          {episode?.diagnosis ? <HeaderField label="Diagnosis" value={episode.diagnosis} /> : null}
          {episode?.bodyRegion ? <HeaderField label="Body region" value={episode.bodyRegion} /> : null}
          <HeaderField label="Signed at" value={formatDate(assessment.signedAt)} />
        </div>
      </header>

      {/* Subjective History */}
      {subjectiveHasContent ? (
        <PrintSection title="Subjective History">
          <TextRow label="Chief complaint" value={form.chiefComplaint} />
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-x-6 gap-y-0.5 text-sm">
            {form.onsetDate ? (
              <div>
                <span className="font-medium text-zinc-700">Onset date: </span>
                {form.onsetDate}
              </div>
            ) : null}
            {form.onsetType ? (
              <div>
                <span className="font-medium text-zinc-700">Onset type: </span>
                <span className="capitalize">{form.onsetType.replace(/_/g, " ")}</span>
              </div>
            ) : null}
            {form.durationWeeks ? (
              <div>
                <span className="font-medium text-zinc-700">Duration: </span>
                {form.durationWeeks} week(s)
              </div>
            ) : null}
            {form.painScoreNrs ? (
              <div>
                <span className="font-medium text-zinc-700">Pain (NRS): </span>
                {form.painScoreNrs}/10
              </div>
            ) : null}
          </div>
          <TextRow label="Aggravating factors" value={form.aggravatingFactors} />
          <TextRow label="Easing factors" value={form.easingFactors} />
          <div className="text-sm mt-1">
            <span className="font-medium text-zinc-700">Previous episodes: </span>
            {form.previousEpisodes ? "Yes" : "No"}
            <span className="font-medium text-zinc-700 ml-4">Previous physiotherapy: </span>
            {form.previousPhysio ? "Yes" : "No"}
          </div>
          <TextRow label="Previous physio outcome" value={form.previousPhysioOutcome} />
        </PrintSection>
      ) : null}

      {/* Body Chart */}
      <PrintSection title="Body Chart">
        <BodyChartCanvas value={bodyChartData} onChange={() => {}} readOnly />
      </PrintSection>

      {/* Flags */}
      {redFlags.length > 0 || yellowFlags.length > 0 ? (
        <PrintSection title="Red & Yellow Flags">
          <div className="grid sm:grid-cols-2 gap-4 text-sm">
            <div>
              <p className="font-medium text-zinc-700 mb-1">Red flags</p>
              {redFlags.length > 0 ? (
                <ul className="list-disc pl-5 space-y-0.5">
                  {redFlags.map((f) => (
                    <li key={f}>{f}</li>
                  ))}
                </ul>
              ) : (
                <p className="text-zinc-500">None recorded</p>
              )}
            </div>
            <div>
              <p className="font-medium text-zinc-700 mb-1">Yellow flags</p>
              {yellowFlags.length > 0 ? (
                <ul className="list-disc pl-5 space-y-0.5">
                  {yellowFlags.map((f) => (
                    <li key={f}>{f}</li>
                  ))}
                </ul>
              ) : (
                <p className="text-zinc-500">None recorded</p>
              )}
            </div>
          </div>
        </PrintSection>
      ) : null}

      {/* Observation */}
      {observationHasContent ? (
        <PrintSection title="Observation & Neurological">
          <TextRow label="Postural findings" value={form.posturalFindings} />
          <TextRow label="Gait findings" value={form.gaitFindings} />
        </PrintSection>
      ) : null}

      {/* ROM */}
      {romEntries.some((r) => r.activeRom !== null || r.passiveRom !== null) ? (
        <PrintSection title="Range of Motion (ROM)">
          <RomMeasurementTable
            value={romEntries.filter((r) => r.activeRom !== null || r.passiveRom !== null)}
            onChange={() => {}}
            readOnly
          />
        </PrintSection>
      ) : null}

      {/* Strength */}
      {strengthEntries.some((s) => s.grade !== null) ? (
        <PrintSection title="Strength Testing (Oxford Scale)">
          <StrengthTestGrid
            value={strengthEntries.filter((s) => s.grade !== null)}
            onChange={() => {}}
            readOnly
          />
        </PrintSection>
      ) : null}

      {/* Special Tests */}
      {performedTests.length > 0 ? (
        <PrintSection title="Special Tests">
          <table className="w-full text-xs border-collapse">
            <thead>
              <tr className="border-b border-zinc-300">
                <th className="text-left px-2 py-1 font-semibold">Region</th>
                <th className="text-left px-2 py-1 font-semibold">Test</th>
                <th className="text-left px-2 py-1 font-semibold">Result</th>
                <th className="text-left px-2 py-1 font-semibold">Notes</th>
              </tr>
            </thead>
            <tbody>
              {performedTests.map((t, i) => (
                <tr key={`${t.region}-${t.testName}-${i}`} className="border-b border-zinc-200">
                  <td className="px-2 py-1">{t.region}</td>
                  <td className="px-2 py-1">{t.testName}</td>
                  <td className="px-2 py-1 capitalize font-medium">
                    {t.result.replace(/_/g, " ")}
                  </td>
                  <td className="px-2 py-1 text-zinc-600">{t.notes || "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </PrintSection>
      ) : null}

      {/* Outcome Scores */}
      {recordedScores.length > 0 ? (
        <PrintSection title="Outcome Scores">
          <table className="w-full text-xs border-collapse">
            <thead>
              <tr className="border-b border-zinc-300">
                <th className="text-left px-2 py-1 font-semibold">Instrument</th>
                <th className="text-center px-2 py-1 font-semibold">Score</th>
                <th className="text-center px-2 py-1 font-semibold">%</th>
                <th className="text-left px-2 py-1 font-semibold">Severity / Interpretation</th>
              </tr>
            </thead>
            <tbody>
              {recordedScores.map((s, i) => (
                <tr key={`${s.scoreName}-${i}`} className="border-b border-zinc-200">
                  <td className="px-2 py-1 font-medium">{s.scoreName}</td>
                  <td className="px-2 py-1 text-center">
                    {s.rawScore ?? "—"}
                    {s.maxScore != null ? ` / ${s.maxScore}` : ""}
                  </td>
                  <td className="px-2 py-1 text-center">
                    {s.percentageScore !== null ? `${s.percentageScore}%` : "—"}
                  </td>
                  <td className="px-2 py-1">{s.severity || "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </PrintSection>
      ) : null}

      {/* Clinical Impression */}
      {impressionHasContent ? (
        <PrintSection title="Clinical Impression & Diagnosis">
          <TextRow label="Clinical impression" value={form.clinicalImpression} />
          <TextRow label="Physio diagnosis" value={form.physioDiagnosis} />
          <TextRow label="ICD-10 suggestion" value={form.icd10Suggestion} />
          <TextRow label="Precautions" value={form.precautions} />
          <TextRow label="Contraindications" value={form.contraindications} />
        </PrintSection>
      ) : null}

      {/* Signature footer */}
      <footer className="mt-8 pt-3 border-t border-zinc-300 break-inside-avoid">
        <div className="grid grid-cols-2 gap-8 text-sm">
          <div>
            <div className="h-10" />
            <div className="border-t border-zinc-400 pt-1">
              <p className="font-medium">{physioLabel}</p>
              <p className="text-[10px] text-zinc-500">Signing physiotherapist</p>
            </div>
          </div>
          <div>
            <div className="h-10" />
            <div className="border-t border-zinc-400 pt-1">
              <p className="text-[10px] text-zinc-500">
                Electronically signed {formatDate(assessment.signedAt)}
              </p>
            </div>
          </div>
        </div>
      </footer>
    </div>
  );
}
