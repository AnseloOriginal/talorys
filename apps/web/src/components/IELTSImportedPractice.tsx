import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { Clock3, ExternalLink, FilePlus2, Play, Save, Trash2 } from "lucide-react";
import { api } from "../lib/api";

type Section = "reading" | "listening" | "writing" | "speaking";
type SourceFile = { name: string; type: string; blob: Blob };
type AnswerMap = Record<string, string>;
type TestSession = {
  started_at: string;
  ends_at: string;
  answers: AnswerMap;
  response: string;
};
type ImportedAssessment = {
  assessed_criteria: { name: string; band: number | null; evidence: string; reason: string; improvement: string }[];
  task_estimated_band: number | null;
  summary: string;
  priority_improvements: string[];
  disclaimer: string;
};
type ImportedAttempt = {
  id: string;
  completed_at: string;
  elapsed_seconds: number;
  answers: AnswerMap;
  response: string;
  score: { correct: number; marked: number } | null;
  assessment?: ImportedAssessment;
};
type ImportedTest = {
  id: string;
  title: string;
  section: Section;
  duration_minutes: number;
  question_count: number;
  answer_key: string;
  task_prompt: string;
  documents: SourceFile[];
  audio: SourceFile | null;
  created_at: string;
  session?: TestSession;
  attempts: ImportedAttempt[];
};

const DB_NAME = "talorys-ielts-imports";
const STORE_NAME = "tests";
const MAX_PDF_BYTES = 20 * 1024 * 1024;
const MAX_AUDIO_BYTES = 60 * 1024 * 1024;
const SECTION_LABELS: Record<Section, string> = {
  reading: "Academic Reading",
  listening: "Listening",
  writing: "Academic Writing",
  speaking: "Speaking",
};

function openImportDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      reject(new Error("This browser does not support local file storage. Try the web app in a modern browser."));
      return;
    }
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE_NAME)) {
        request.result.createObjectStore(STORE_NAME, { keyPath: "id" });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("Could not open local IELTS storage."));
    request.onblocked = () => reject(new Error("Local IELTS storage is blocked by another tab. Close other Talorys tabs and retry."));
  });
}

async function storeImportedTest(test: ImportedTest): Promise<void> {
  const db = await openImportDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction(STORE_NAME, "readwrite");
      transaction.objectStore(STORE_NAME).put(test);
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error ?? new Error("Could not save the imported test."));
      transaction.onabort = () => reject(transaction.error ?? new Error("The local save was cancelled."));
    });
  } finally {
    db.close();
  }
}

async function readImportedTests(): Promise<ImportedTest[]> {
  const db = await openImportDb();
  try {
    return await new Promise<ImportedTest[]>((resolve, reject) => {
      const request = db.transaction(STORE_NAME, "readonly").objectStore(STORE_NAME).getAll();
      request.onsuccess = () => resolve((request.result as ImportedTest[]).sort((a, b) => b.created_at.localeCompare(a.created_at)));
      request.onerror = () => reject(request.error ?? new Error("Could not read imported tests."));
    });
  } finally {
    db.close();
  }
}

async function deleteImportedTest(id: string): Promise<void> {
  const db = await openImportDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction(STORE_NAME, "readwrite");
      transaction.objectStore(STORE_NAME).delete(id);
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error ?? new Error("Could not delete the imported test."));
    });
  } finally {
    db.close();
  }
}

export function normalizeImportedAnswer(value: string): string {
  return value.normalize("NFKC").toLocaleLowerCase().replace(/[.,!?;:'"()[\]{}]/g, "").replace(/\s+/g, " ").trim();
}

export function parseImportedAnswerKey(value: string): Record<string, string> {
  const parsed: Record<string, string> = {};
  for (const line of value.split(/\r?\n|;/)) {
    const match = line.match(/^\s*(\d{1,2})\s*(?:=|:|-)\s*(.*?)\s*$/);
    if (match?.[1] && match[2]?.trim()) parsed[String(Number(match[1]))] = match[2].trim();
  }
  return parsed;
}

export function markImportedAnswers(answers: AnswerMap, answerKey: string): { correct: number; marked: number } | null {
  const key = parseImportedAnswerKey(answerKey);
  const entries = Object.entries(key);
  if (entries.length === 0) return null;
  const correct = entries.filter(([number, expected]) =>
    normalizeImportedAnswer(answers[number] ?? "") === normalizeImportedAnswer(expected),
  ).length;
  return { correct, marked: entries.length };
}

function formatTime(seconds: number): string {
  const safe = Math.max(0, seconds);
  return `${Math.floor(safe / 60).toString().padStart(2, "0")}:${(safe % 60).toString().padStart(2, "0")}`;
}

function defaultDuration(section: Section): number {
  return section === "reading" ? 60 : section === "listening" ? 30 : section === "writing" ? 60 : 15;
}

export function IELTSImportedPractice() {
  const [tests, setTests] = useState<ImportedTest[]>([]);
  const [selected, setSelected] = useState<ImportedTest | null>(null);
  const [section, setSection] = useState<Section>("reading");
  const [title, setTitle] = useState("");
  const [duration, setDuration] = useState("60");
  const [questionCount, setQuestionCount] = useState("40");
  const [answerKey, setAnswerKey] = useState("");
  const [taskPrompt, setTaskPrompt] = useState("");
  const [assessing, setAssessing] = useState(false);
  const [documents, setDocuments] = useState<File[]>([]);
  const [audio, setAudio] = useState<File | null>(null);
  const [documentIndex, setDocumentIndex] = useState(0);
  const [documentUrls, setDocumentUrls] = useState<string[]>([]);
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now());
  const [latestAttempt, setLatestAttempt] = useState<ImportedAttempt | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [finalizing, setFinalizing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    let mounted = true;
    void readImportedTests()
      .then((rows) => { if (mounted) setTests(rows); })
      .catch((reason: unknown) => {
        if (mounted) setError(reason instanceof Error ? reason.message : "Could not load local IELTS tests.");
      })
      .finally(() => { if (mounted) setLoading(false); });
    return () => { mounted = false; };
  }, []);

  useEffect(() => {
    if (!selected) {
      setDocumentUrls([]);
      setAudioUrl(null);
      return;
    }
    const urls = selected.documents.map((file) => URL.createObjectURL(file.blob));
    const recordingUrl = selected.audio ? URL.createObjectURL(selected.audio.blob) : null;
    setDocumentUrls(urls);
    setAudioUrl(recordingUrl);
    return () => {
      urls.forEach((url) => { URL.revokeObjectURL(url); });
      if (recordingUrl) URL.revokeObjectURL(recordingUrl);
    };
  }, [selected?.id]);

  useEffect(() => {
    if (!selected?.session) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [selected?.id, selected?.session?.ends_at]);

  const updateSelected = useCallback(async (updated: ImportedTest) => {
    setSelected(updated);
    setTests((current) => current.map((item) => item.id === updated.id ? updated : item));
    await storeImportedTest(updated);
  }, []);

  const finishAttempt = useCallback(async () => {
    if (!selected?.session || finalizing) return;
    setFinalizing(true);
    setError(null);
    try {
      const session = selected.session;
      const endedAt = Math.min(Date.now(), Date.parse(session.ends_at));
      const attempt: ImportedAttempt = {
        id: crypto.randomUUID(),
        completed_at: new Date().toISOString(),
        elapsed_seconds: Math.max(0, Math.round((endedAt - Date.parse(session.started_at)) / 1000)),
        answers: session.answers,
        response: session.response,
        score: selected.section === "reading" || selected.section === "listening"
          ? markImportedAnswers(session.answers, selected.answer_key)
          : null,
      };
      const updated: ImportedTest = {
        ...selected,
        session: undefined,
        attempts: [attempt, ...selected.attempts].slice(0, 20),
      };
      await updateSelected(updated);
      setLatestAttempt(attempt);
      setNotice("Your attempt was saved on this device.");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not finish this attempt.");
    } finally {
      setFinalizing(false);
    }
  }, [finalizing, selected, updateSelected]);

  const remainingSeconds = selected?.session
    ? Math.max(0, Math.ceil((Date.parse(selected.session.ends_at) - now) / 1000))
    : 0;

  useEffect(() => {
    if (selected?.session && remainingSeconds === 0 && !finalizing) void finishAttempt();
  }, [finalizing, finishAttempt, remainingSeconds, selected?.session]);

  const startOrResume = async (test: ImportedTest) => {
    setError(null);
    setNotice(null);
    setLatestAttempt(null);
    setSelected(test);
    setDocumentIndex(0);
    if (!test.session) {
      const started = Date.now();
      const session: TestSession = {
        started_at: new Date(started).toISOString(),
        ends_at: new Date(started + test.duration_minutes * 60_000).toISOString(),
        answers: {},
        response: "",
      };
      const updated = { ...test, session };
      try {
        await updateSelected(updated);
      } catch (reason) {
        setError(reason instanceof Error ? reason.message : "Could not start the test.");
      }
    }
  };

  const importTest = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError(null);
    setNotice(null);
    if (!title.trim()) { setError("Enter a name for this practice test."); return; }
    if (documents.length === 0) { setError("Choose at least one PDF question paper or stimulus document."); return; }
    if (documents.length > 6) { setError("Import up to six PDF documents per test."); return; }
    if (documents.some((file) => file.size > MAX_PDF_BYTES || (!file.type.includes("pdf") && !file.name.toLowerCase().endsWith(".pdf")))) {
      setError("Each PDF must be a PDF file no larger than 20 MB."); return;
    }
    if (audio && (audio.size > MAX_AUDIO_BYTES || !audio.type.startsWith("audio/"))) {
      setError("Choose an audio file no larger than 60 MB."); return;
    }
    const durationMinutes = Number(duration);
    const count = Number(questionCount);
    if (!Number.isInteger(durationMinutes) || durationMinutes < 1 || durationMinutes > 180) {
      setError("Time limit must be between 1 and 180 minutes."); return;
    }
    if ((section === "reading" || section === "listening") && (!Number.isInteger(count) || count < 1 || count > 40)) {
      setError("Question count must be between 1 and 40."); return;
    }
    setSaving(true);
    try {
      const test: ImportedTest = {
        id: crypto.randomUUID(),
        title: title.trim(),
        section,
        duration_minutes: durationMinutes,
        question_count: section === "reading" || section === "listening" ? count : 0,
        answer_key: answerKey,
        task_prompt: taskPrompt.trim(),
        documents: documents.map((file) => ({ name: file.name, type: file.type || "application/pdf", blob: file })),
        audio: audio ? { name: audio.name, type: audio.type, blob: audio } : null,
        created_at: new Date().toISOString(),
        attempts: [],
      };
      await storeImportedTest(test);
      setTests((current) => [test, ...current]);
      setTitle("");
      setAnswerKey("");
      setTaskPrompt("");
      setDocuments([]);
      setAudio(null);
      setNotice("Imported. The files are stored in this browser only; they were not uploaded to Talorys.");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not save these files locally. Check available browser storage.");
    } finally {
      setSaving(false);
    }
  };

  const removeTest = async (test: ImportedTest) => {
    if (!window.confirm(`Delete "${test.title}" and its local files and attempts from this browser?`)) return;
    try {
      await deleteImportedTest(test.id);
      setTests((current) => current.filter((item) => item.id !== test.id));
      if (selected?.id === test.id) setSelected(null);
      setNotice("Imported test and its local data were deleted.");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not delete this test.");
    }
  };

  const requestAiFeedback = async (attempt: ImportedAttempt) => {
    if (!selected) return;
    if (selected.task_prompt.trim().length < 10) {
      setError("Add the Writing task prompt or Speaking cue card text before requesting AI feedback.");
      return;
    }
    if (attempt.response.trim().length < 30) {
      setError("Your response needs at least 30 characters for a meaningful assessment.");
      return;
    }
    setAssessing(true);
    setError(null);
    try {
      const result = await api<{ assessment: ImportedAssessment }>("/ielts/imported/assess", {
        method: "POST",
        body: { section: selected.section, task_prompt: selected.task_prompt, response_text: attempt.response },
      });
      const assessedAttempt = { ...attempt, assessment: result.assessment };
      const updated: ImportedTest = {
        ...selected,
        attempts: selected.attempts.map((item) => item.id === attempt.id ? assessedAttempt : item),
      };
      await updateSelected(updated);
      setLatestAttempt(assessedAttempt);
      setNotice("AI feedback saved locally. Only the task prompt and your response were sent to the configured AI provider; your PDF and audio files stayed on this device.");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not assess this response.");
    } finally {
      setAssessing(false);
    }
  };

  const updateSession = (patch: Partial<TestSession>) => {
    if (!selected?.session) return;
    const updated = { ...selected, session: { ...selected.session, ...patch } };
    setSelected(updated);
    setTests((current) => current.map((item) => item.id === updated.id ? updated : item));
    void storeImportedTest(updated).catch((reason: unknown) => {
      setError(reason instanceof Error ? reason.message : "Could not save your answer locally.");
    });
  };

  const answerKeyCount = useMemo(() => Object.keys(parseImportedAnswerKey(selected?.answer_key ?? "")).length, [selected?.answer_key]);
  const selectedDocument = selected?.documents[documentIndex];
  const selectedDocumentUrl = documentUrls[documentIndex];
  const isObjective = selected?.section === "reading" || selected?.section === "listening";
  const latestSavedAttempt = latestAttempt ?? selected?.attempts[0] ?? null;

  return (
    <section className="mt-8 space-y-4 rounded-xl border border-border bg-surface p-4 sm:p-5">
      <div>
        <p className="text-xs font-semibold uppercase tracking-wide text-accent">Personal study workspace</p>
        <h2 className="mt-1 text-lg font-semibold">Import and take a practice test</h2>
        <p className="mt-1 max-w-3xl text-sm text-fg-muted">
          Open PDFs and listening recordings you are authorised to use, work against a timer, and save your answers.
          Files and attempts stay in this browser on this device; they are not sent to the Talorys API.
        </p>
      </div>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <form onSubmit={importTest} className="space-y-3 rounded-lg border border-border p-4">
          <div className="flex items-center gap-2"><FilePlus2 className="h-4 w-4" /><h3 className="font-semibold">Import materials</h3></div>
          <label className="block text-sm">Test name
            <input value={title} onChange={(event) => setTitle(event.target.value)} maxLength={120} required placeholder="e.g. Official Academic Reading — Sample 1" className="mt-1 h-10 w-full rounded-lg border border-border bg-surface px-3" />
          </label>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block text-sm">Section
              <select value={section} onChange={(event) => { const next = event.target.value as Section; setSection(next); setDuration(String(defaultDuration(next))); }} className="mt-1 h-10 w-full rounded-lg border border-border bg-surface px-3">
                {Object.entries(SECTION_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select>
            </label>
            <label className="block text-sm">Time limit (minutes)
              <input type="number" min={1} max={180} value={duration} onChange={(event) => setDuration(event.target.value)} className="mt-1 h-10 w-full rounded-lg border border-border bg-surface px-3" />
            </label>
          </div>
          {(section === "writing" || section === "speaking") && (
            <label className="block text-sm">Task prompt / Speaking cue card (optional)
              <textarea value={taskPrompt} onChange={(event) => setTaskPrompt(event.target.value)} rows={3} maxLength={6000} placeholder="Paste the task wording here if you may want AI feedback later." className="mt-1 w-full rounded-lg border border-border bg-surface p-3 text-sm" />
              <span className="mt-1 block text-xs text-fg-muted">This remains local unless you later choose Request AI feedback. That action sends only this text and your written response to the configured AI provider.</span>
            </label>
          )}
          {(section === "reading" || section === "listening") && (
            <>
              <label className="block text-sm">Number of questions
                <input type="number" min={1} max={40} value={questionCount} onChange={(event) => setQuestionCount(event.target.value)} className="mt-1 h-10 w-full rounded-lg border border-border bg-surface px-3" />
              </label>
              <label className="block text-sm">Answer key (optional)
                <textarea value={answerKey} onChange={(event) => setAnswerKey(event.target.value)} rows={3} placeholder={"One answer per line, e.g.\n1 = B\n2 = water pollution\n3 = 1974"} className="mt-1 w-full rounded-lg border border-border bg-surface p-3 text-sm" />
                <span className="mt-1 block text-xs text-fg-muted">Talorys can mark only the answers for which you provide a key. It will not convert a mini-test score into an IELTS band.</span>
              </label>
            </>
          )}
          <label className="block text-sm">Question paper / reading passage PDFs
            <input type="file" accept="application/pdf,.pdf" multiple onChange={(event) => setDocuments(Array.from(event.target.files ?? []))} className="mt-1 block w-full text-sm file:mr-3 file:rounded-md file:border-0 file:bg-muted file:px-3 file:py-2" />
            <span className="mt-1 block text-xs text-fg-muted">PDF only · up to 6 files · 20 MB each. Select a question paper and any separate passage or task sheet.</span>
          </label>
          <label className="block text-sm">Listening audio (optional)
            <input type="file" accept="audio/*" onChange={(event) => setAudio(event.target.files?.[0] ?? null)} className="mt-1 block w-full text-sm file:mr-3 file:rounded-md file:border-0 file:bg-muted file:px-3 file:py-2" />
            <span className="mt-1 block text-xs text-fg-muted">Audio file · up to 60 MB. Only attach audio you are authorised to store.</span>
          </label>
          {documents.length > 0 && <p className="text-xs text-fg-muted">Selected: {documents.map((file) => file.name).join(", ")}</p>}
          {audio && <p className="text-xs text-fg-muted">Audio: {audio.name}</p>}
          <button type="submit" disabled={saving} className="inline-flex min-h-10 items-center gap-2 rounded-lg bg-accent px-4 py-2 text-sm font-semibold text-accent-fg disabled:opacity-50">
            <Save className="h-4 w-4" />{saving ? "Saving locally…" : "Import to this device"}
          </button>
        </form>

        <div className="rounded-lg border border-border p-4">
          <div className="flex items-center justify-between gap-2">
            <h3 className="font-semibold">Your imported tests</h3>
            <span className="text-xs text-fg-muted">{tests.length} saved</span>
          </div>
          {loading ? <p className="mt-3 text-sm text-fg-muted">Loading local tests…</p> : tests.length === 0 ? (
            <p className="mt-3 text-sm text-fg-muted">No imported tests yet. Select a PDF above to create your first personal test.</p>
          ) : (
            <ul className="mt-3 divide-y divide-border">
              {tests.map((test) => (
                <li key={test.id} className="flex items-center justify-between gap-2 py-3">
                  <button type="button" onClick={() => startOrResume(test)} className="min-w-0 flex-1 text-left">
                    <span className="block truncate text-sm font-semibold">{test.title}</span>
                    <span className="mt-0.5 block text-xs capitalize text-fg-muted">{SECTION_LABELS[test.section]} · {test.duration_minutes} min · {test.attempts.length} completed {test.session ? "· in progress" : ""}</span>
                    <span className="mt-1 block text-xs font-semibold text-accent">{test.session ? "Resume test" : "Open test"}</span>
                  </button>
                  <button type="button" onClick={() => void removeTest(test)} aria-label={`Delete ${test.title}`} className="rounded-md p-2 text-fg-muted hover:bg-muted hover:text-fg"><Trash2 className="h-4 w-4" /></button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>

      {error && <p role="alert" className="rounded-lg border border-danger/30 bg-danger/5 p-3 text-sm">{error}</p>}
      {notice && <p role="status" className="rounded-lg bg-muted p-3 text-sm">{notice}</p>}

      {selected && (
        <div className="space-y-4 rounded-lg border border-border p-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <p className="text-xs font-semibold uppercase tracking-wide text-fg-muted">{SECTION_LABELS[selected.section]} · Imported personal material</p>
              <h3 className="mt-1 text-lg font-semibold">{selected.title}</h3>
            </div>
            {selected.session ? (
              <div className="flex items-center gap-2 rounded-lg bg-muted px-3 py-2 font-mono text-lg font-semibold tabular-nums">
                <Clock3 className="h-4 w-4" />{formatTime(remainingSeconds)}
              </div>
            ) : (
              <button type="button" onClick={() => void startOrResume(selected)} className="inline-flex min-h-10 items-center gap-2 rounded-lg bg-accent px-4 py-2 text-sm font-semibold text-accent-fg">
                <Play className="h-4 w-4" />{selected.attempts.length ? "Start another attempt" : "Start timed test"}
              </button>
            )}
          </div>

          {selected.documents.length > 1 && (
            <div className="flex flex-wrap gap-2" role="group" aria-label="Choose imported PDF">
              {selected.documents.map((document, index) => (
                <button key={document.name + index} type="button" onClick={() => setDocumentIndex(index)} aria-pressed={documentIndex === index} className={`rounded-md border px-3 py-2 text-xs ${documentIndex === index ? "border-accent bg-muted font-semibold" : "border-border"}`}>
                  {document.name}
                </button>
              ))}
            </div>
          )}
          {selectedDocument && selectedDocumentUrl && (
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <h4 className="truncate text-sm font-semibold">{selectedDocument.name}</h4>
                <a href={selectedDocumentUrl} target="_blank" rel="noopener noreferrer" className="inline-flex shrink-0 items-center gap-1 text-xs font-semibold text-accent hover:underline">Open separately <ExternalLink className="h-3 w-3" /></a>
              </div>
              <iframe src={selectedDocumentUrl} title={selectedDocument.name} className="h-[min(72vh,760px)] w-full rounded-lg border border-border bg-white" />
            </div>
          )}
          {audioUrl && selected.audio && (
            <div className="rounded-lg bg-muted p-3">
              <p className="mb-2 text-sm font-medium">Listening audio · {selected.audio.name}</p>
              {/* biome-ignore lint/a11y/useMediaCaption: Imported recordings may not include a separate caption file; Talorys must not invent a transcript. */}
              <audio controls preload="metadata" src={audioUrl} className="w-full">Your browser cannot play this audio file.</audio>
            </div>
          )}

          {selected.session && isObjective && (
            <div className="space-y-3">
              <div>
                <h4 className="font-semibold">Answer sheet</h4>
                <p className="text-xs text-fg-muted">Enter one response per question. Your answers are saved locally as you type.</p>
              </div>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-5">
                {Array.from({ length: selected.question_count }, (_, index) => {
                  const number = String(index + 1);
                  return <label key={number} className="text-xs text-fg-muted">Question {number}
                    <input value={selected.session?.answers[number] ?? ""} onChange={(event) => updateSession({ answers: { ...selected.session?.answers, [number]: event.target.value } })} maxLength={120} aria-label={`Answer to question ${number}`} className="mt-1 h-9 w-full rounded-md border border-border bg-surface px-2 text-sm text-fg" />
                  </label>;
                })}
              </div>
              {answerKeyCount > 0 && <p className="text-xs text-fg-muted">Answer key loaded for {answerKeyCount} question(s). Only keyed answers will be marked.</p>}
            </div>
          )}

          {(selected.section === "writing" || selected.section === "speaking") && !selected.session && (
            <label className="block text-sm font-medium">Task prompt for optional AI feedback
              <textarea value={selected.task_prompt} onChange={(event) => {
                const updated = { ...selected, task_prompt: event.target.value };
                setSelected(updated);
                setTests((current) => current.map((item) => item.id === updated.id ? updated : item));
                void storeImportedTest(updated).catch((reason: unknown) => setError(reason instanceof Error ? reason.message : "Could not save the task prompt."));
              }} rows={3} maxLength={6000} className="mt-2 w-full rounded-lg border border-border bg-surface p-3 text-sm leading-6" />
            </label>
          )}

          {selected.session && !isObjective && (
            <label className="block text-sm font-medium">{selected.section === "writing" ? "Your Writing response" : "Speaking notes / transcript"}
              <textarea value={selected.session.response} onChange={(event) => updateSession({ response: event.target.value })} rows={selected.section === "writing" ? 18 : 12} maxLength={30000} placeholder={selected.section === "writing" ? "Write your response here…" : "Record your response separately, or enter a transcript / notes here…"} className="mt-2 w-full rounded-lg border border-border bg-surface p-3 text-sm leading-6" />
              {selected.section === "speaking" && <span className="mt-2 block text-xs text-fg-muted">This workspace stores a transcript or notes only. It does not record your voice or assess pronunciation.</span>}
            </label>
          )}

          {selected.session && (
            <button type="button" disabled={finalizing} onClick={() => void finishAttempt()} className="min-h-10 rounded-lg bg-accent px-4 py-2 text-sm font-semibold text-accent-fg disabled:opacity-50">
              {finalizing ? "Saving attempt…" : "Finish and save attempt"}
            </button>
          )}

          {latestAttempt && (
            <div className="rounded-lg bg-muted p-3">
              <h4 className="font-semibold">Attempt saved</h4>
              <p className="mt-1 text-sm text-fg-muted">Completed {new Date(latestAttempt.completed_at).toLocaleString()} · {Math.round(latestAttempt.elapsed_seconds / 60)} minutes used.</p>
              {latestAttempt.score ? (
                <p className="mt-2 text-lg font-semibold">Correct: {latestAttempt.score.correct} / {latestAttempt.score.marked} keyed answers</p>
              ) : (
                <p className="mt-2 text-sm">No answer key was supplied, so Talorys saved your responses without inventing a score. Compare them with the publisher's answer key.</p>
              )}
            </div>
          )}
          {!selected.session && latestSavedAttempt && (selected.section === "writing" || selected.section === "speaking") && (
            <div className="space-y-3 rounded-lg bg-muted p-3">
              <h4 className="font-semibold">AI-assisted response feedback</h4>
              <p className="text-xs text-fg-muted">
                Optional. When requested, Talorys sends the task prompt and your response text to the configured AI provider.
                Imported PDFs and recordings are not sent. This is practice feedback, not an official score.
              </p>
              {latestSavedAttempt.assessment ? (
                <div className="space-y-3">
                  <p className="text-sm">{latestSavedAttempt.assessment.disclaimer}</p>
                  <p className="text-sm">{latestSavedAttempt.assessment.summary}</p>
                  {typeof latestSavedAttempt.assessment.task_estimated_band === "number" && (
                    <p className="text-lg font-semibold">Estimated single-task band: {latestSavedAttempt.assessment.task_estimated_band}</p>
                  )}
                  {latestSavedAttempt.assessment.assessed_criteria.map((criterion) => (
                    <article key={criterion.name} className="rounded-lg border border-border bg-surface p-3">
                      <div className="flex items-center justify-between gap-2">
                        <strong className="text-sm">{criterion.name.replaceAll("_", " ")}</strong>
                        <strong>{criterion.band === null ? "Not assessed" : criterion.band}</strong>
                      </div>
                      {criterion.evidence && <p className="mt-1 text-xs text-fg-muted">Evidence: {criterion.evidence}</p>}
                      <p className="mt-2 text-sm">{criterion.reason}</p>
                      <p className="mt-1 text-sm text-fg-muted">Improve: {criterion.improvement}</p>
                    </article>
                  ))}
                  <ul className="list-disc pl-5 text-sm">
                    {latestSavedAttempt.assessment.priority_improvements.map((item, index) => <li key={index}>{item}</li>)}
                  </ul>
                </div>
              ) : (
                <button type="button" disabled={assessing || latestSavedAttempt.response.trim().length < 30 || selected.task_prompt.trim().length < 10}
                  onClick={() => void requestAiFeedback(latestSavedAttempt)}
                  className="min-h-10 rounded-lg bg-accent px-4 py-2 text-sm font-semibold text-accent-fg disabled:opacity-50">
                  {assessing ? "Assessing response…" : "Request AI feedback"}
                </button>
              )}
            </div>
          )}
          {!selected.session && selected.attempts.length > 0 && !latestAttempt && (
            <div className="rounded-lg bg-muted p-3">
              <h4 className="font-semibold">Previous attempts</h4>
              <ul className="mt-2 space-y-1 text-sm">
                {selected.attempts.slice(0, 5).map((attempt) => (
                  <li key={attempt.id} className="flex flex-wrap justify-between gap-2">
                    <span>{new Date(attempt.completed_at).toLocaleString()}</span>
                    <span>{attempt.score ? `${attempt.score.correct}/${attempt.score.marked} keyed answers` : "Saved · self-mark"}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}

      <p className="rounded-lg bg-muted p-3 text-xs leading-5 text-fg-muted">
        Import only materials you are permitted to store and use. Publisher terms still apply. Talorys does not extract,
        scrape or redistribute official questions; the PDF/audio files are held in this browser's IndexedDB and are
        never uploaded to the Talorys API. Clearing this site's browser data can erase these local copies. Imported
        test scores are practice results, not official IELTS scores or validated band estimates.
      </p>
    </section>
  );
}
