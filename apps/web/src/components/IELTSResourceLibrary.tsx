import { useMemo, useState } from "react";
import { BookOpen, ClipboardCheck, ExternalLink, Headphones, Mic, PenLine, ShieldCheck } from "lucide-react";

type ResourceCategory = "All" | "Full test" | "Reading" | "Listening" | "Writing" | "Speaking" | "Scoring";
type Resource = {
  title: string;
  provider: string;
  category: Exclude<ResourceCategory, "All">;
  description: string;
  access: string;
  url: string;
};

const resources: Resource[] = [
  {
    title: "IELTS Academic sample test questions",
    provider: "IELTS Partners",
    category: "Full test",
    description: "Official Academic sample tasks across Listening, Reading, Writing and Speaking, including answer keys, transcripts, model responses and a computer-practice experience.",
    access: "Free official sample materials",
    url: "https://www.ielts.org/take-a-test/preparation-resources/sample-test-questions/academic-test",
  },
  {
    title: "IELTS computer familiarisation test",
    provider: "British Council",
    category: "Full test",
    description: "Try a sample computer-based IELTS experience for all four skills. Free results are provided for Listening and Reading; Writing and Speaking are not scored by this familiarisation test.",
    access: "Free familiarisation test",
    url: "https://takeielts.britishcouncil.org/prepare/ielts-free-practice-mock-tests/ielts-familiarisation-test",
  },
  {
    title: "IELTS Academic free practice tests",
    provider: "British Council",
    category: "Full test",
    description: "Official practice exercises for Academic Listening, Reading, Writing and Speaking. Some additional IELTS Ready resources may have separate access requirements.",
    access: "Free practice resources",
    url: "https://takeielts.britishcouncil.org/prepare/ielts-free-practice-mock-tests/academic",
  },
  {
    title: "IELTS practice materials",
    provider: "IDP IELTS",
    category: "Full test",
    description: "Free sample questions and practice materials to understand the test format, practise under timed conditions and compare responses with model answers.",
    access: "Free sample materials",
    url: "https://ielts.idp.com/about/ielts-practice-materials",
  },
  {
    title: "Academic Reading practice",
    provider: "IDP IELTS",
    category: "Reading",
    description: "Understand the three-passage Academic Reading format and practise with official sample question types.",
    access: "Free practice material",
    url: "https://ielts.idp.com/prepare/article-free-practice-tests/",
  },
  {
    title: "Academic Listening practice",
    provider: "IDP IELTS",
    category: "Listening",
    description: "Learn the four-part, 40-question Listening format and practise the range of question types used in the test.",
    access: "Free practice material",
    url: "https://ielts.idp.com/about/ielts-academic-preparation/ielts-academic-listening",
  },
  {
    title: "Academic Writing practice",
    provider: "British Council",
    category: "Writing",
    description: "Practise Academic Task 1 data descriptions and Task 2 essays, with guidance on planning and structuring responses.",
    access: "Free practice material",
    url: "https://takeielts.britishcouncil.org/prepare/ielts-free-practice-mock-tests/academic",
  },
  {
    title: "Speaking practice and test format",
    provider: "British Council",
    category: "Speaking",
    description: "Practise the three-part interview format and explore sample speaking exercises.",
    access: "Free practice material",
    url: "https://takeielts.britishcouncil.org/prepare/ielts-free-practice-mock-tests/academic",
  },
  {
    title: "IELTS scoring in detail",
    provider: "IELTS Partners",
    category: "Scoring",
    description: "Official explanation of the nine-band scale, component scores, overall band calculation and raw-score conversions.",
    access: "Free official guidance",
    url: "https://ielts.org/take-a-test/your-results/ielts-scoring-in-detail",
  },
  {
    title: "How IELTS is assessed",
    provider: "British Council",
    category: "Scoring",
    description: "Understand the public assessment criteria used for Writing and Speaking, including the four criteria for each skill.",
    access: "Free official guidance",
    url: "https://takeielts.britishcouncil.org/results/how-is-ielts-assessed",
  },
];

const categories: ResourceCategory[] = ["All", "Full test", "Reading", "Listening", "Writing", "Speaking", "Scoring"];
const icons = {
  "Full test": ClipboardCheck,
  Reading: BookOpen,
  Listening: Headphones,
  Writing: PenLine,
  Speaking: Mic,
  Scoring: ShieldCheck,
};

export function IELTSResourceLibrary() {
  const [category, setCategory] = useState<ResourceCategory>("All");
  const visible = useMemo(
    () => category === "All" ? resources : resources.filter((resource) => resource.category === category),
    [category],
  );

  return (
    <section className="mt-8 rounded-xl border border-border bg-surface p-4 sm:p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wide text-accent">Curated official sources</p>
          <h2 className="mt-1 text-lg font-semibold">Official IELTS resource library</h2>
          <p className="mt-1 max-w-2xl text-sm text-fg-muted">
            Free practice materials from IELTS, the British Council and IDP. Open the original source to use its
            recordings, interactive tests, answer keys and model responses.
          </p>
        </div>
        <ShieldCheck className="h-5 w-5 text-fg-muted" aria-hidden />
      </div>

      <div role="group" aria-label="Filter official IELTS resources" className="mt-4 flex gap-2 overflow-x-auto pb-1">
        {categories.map((item) => (
          <button
            key={item}
            type="button"
            aria-pressed={category === item}
            onClick={() => setCategory(item)}
            className={`shrink-0 rounded-full border px-3 py-1.5 text-xs font-medium transition-colors ${
              category === item
                ? "border-accent bg-accent text-accent-fg"
                : "border-border bg-surface text-fg-muted hover:bg-muted"
            }`}
          >
            {item}
          </button>
        ))}
      </div>

      <div className="mt-4 grid gap-3 md:grid-cols-2">
        {visible.map((resource) => {
          const Icon = icons[resource.category];
          return (
            <article key={resource.title} className="flex min-w-0 flex-col rounded-lg border border-border p-4">
              <div className="flex items-start gap-3">
                <span className="rounded-lg bg-muted p-2"><Icon className="h-4 w-4" aria-hidden /></span>
                <div className="min-w-0 flex-1">
                  <p className="text-xs font-medium text-fg-muted">{resource.provider} · {resource.category}</p>
                  <h3 className="mt-1 font-semibold leading-snug">{resource.title}</h3>
                </div>
              </div>
              <p className="mt-3 flex-1 text-sm leading-6 text-fg-muted">{resource.description}</p>
              <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3">
                <span className="text-xs text-fg-muted">{resource.access}</span>
                <a
                  href={resource.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 text-sm font-semibold text-accent hover:underline"
                >
                  Open source <ExternalLink className="h-3.5 w-3.5" aria-hidden />
                </a>
              </div>
            </article>
          );
        })}
      </div>

      <p className="mt-4 rounded-lg bg-muted p-3 text-xs leading-5 text-fg-muted">
        These links open materials on their publishers' websites. Talorys does not download, copy, rehost or modify
        official IELTS questions, PDFs, recordings or answer keys. Availability and access conditions are controlled
        by each publisher. Talorys-generated practice is original and separate from official IELTS material.
      </p>
    </section>
  );
}
