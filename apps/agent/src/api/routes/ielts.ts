import { z } from "zod";
import { Hono } from "hono";
import type { AppEnv } from "../app";
import { body } from "../middleware";
import { AppError, ValidationError } from "../errors";

export const ieltsRoutes = new Hono<AppEnv>();

// A passage, ten questions and an answer key do not fit in the chat reply limit (1024 by default).
const IELTS_GENERATE_TOKENS = 8000;
const IELTS_ASSESS_TOKENS = 4000;
const IELTS_TIMEOUT_MS = 120_000;

const sectionSchema = z.enum(["reading", "listening", "writing", "speaking"]);
const generateSchema = z.object({
  section: sectionSchema,
  difficulty: z.enum(["5-6", "6-7", "7-8", "8-9"]).default("6-7"),
  focus: z.string().trim().max(160).optional().default(""),
});
const answerSchema = z.object({
  answers: z.record(z.string(), z.string().max(5000)).default({}),
  response_text: z.string().max(20_000).optional().default(""),
});

type Question = { id: string; prompt: string; type: "choice" | "short"; options?: string[]; answer: string; accepted?: string[]; explanation: string };
type PracticeTest = {
  section: z.infer<typeof sectionSchema>;
  title: string;
  instructions: string[];
  passage?: string;
  audio_script?: string;
  task_prompt?: string;
  speaking_parts?: { part: number; prompts: string[] }[];
  questions: Question[];
};

const generatedTestSchema = z.object({
  title: z.string().min(5).max(160),
  instructions: z.array(z.string().min(3).max(500)).min(1).max(8),
  passage: z.string().max(18_000).optional(),
  audio_script: z.string().max(12_000).optional(),
  task_prompt: z.string().max(5_000).optional(),
  speaking_parts: z.array(z.object({ part: z.number().int().min(1).max(3), prompts: z.array(z.string().min(5).max(500)).min(1).max(8) })).max(3).optional(),
  questions: z.array(z.object({
    id: z.string().regex(/^[a-z0-9_-]{1,24}$/i),
    prompt: z.string().min(5).max(700),
    type: z.enum(["choice", "short"]),
    options: z.array(z.string().min(1).max(180)).min(2).max(5).optional(),
    answer: z.string().min(1).max(300),
    accepted: z.array(z.string().min(1).max(300)).max(8).optional(),
    explanation: z.string().min(5).max(600),
  })).max(20),
});

const assessmentSchema = z.object({
  assessed_criteria: z.array(z.object({
    name: z.string().min(1).max(80),
    band: z.number().min(0).max(9).refine((value) => Number.isInteger(value * 2)),
    evidence: z.string().min(1).max(500),
    reason: z.string().min(5).max(1200),
    improvement: z.string().min(5).max(600),
  })).min(3).max(4),
  summary: z.string().min(10).max(2500),
  priority_improvements: z.array(z.string().min(5).max(500)).min(1).max(6),
});

function parseJson(text: string): unknown {
  const cleaned = text.trim().replace(/^\x60\x60\x60(?:json)?\s*/i, "").replace(/\s*\x60\x60\x60$/, "");
  // Models often write null for fields that do not apply; treat those as absent.
  try { return JSON.parse(cleaned, (_key, value: unknown) => value === null ? undefined : value); }
  catch { throw new AppError("AI_UNAVAILABLE", "The AI returned invalid JSON. Please generate or grade again."); }
}

function publicContent(content: PracticeTest): Omit<PracticeTest, "questions"> & { questions: Omit<Question, "answer" | "accepted">[] } {
  return {
    ...content,
    questions: content.questions.map((question) =>
      Object.fromEntries(Object.entries(question).filter(([key]) => key !== "answer" && key !== "accepted")) as Omit<Question, "answer" | "accepted">,
    ),
  };
}

export function normalizeAnswer(value: string): string {
  return value.normalize("NFKC").trim().toLocaleLowerCase().replace(/[.,!?;:'"()]|\[|\]|\{|\}/g, "").replace(/\s+/g, " ");
}

export function isIeltsAnswerCorrect(submitted: string, canonical: string, accepted: string[] = []): boolean {
  const candidate = normalizeAnswer(submitted);
  return candidate.length > 0 && [canonical, ...accepted].some((answer) => normalizeAnswer(answer) === candidate);
}

ieltsRoutes.get("/ielts", (c) => {
  const db = c.env.agent.services.db;
  const tests = db.all<{ id: string; section: string; title: string; created_at: string }>(
    "SELECT id, section, title, created_at FROM tal_ielts_tests ORDER BY created_at DESC LIMIT 30",
  );
  const attempts = db.all<{ id: string; test_id: string; section: string; score_json: string; created_at: string }>(
    "SELECT id, test_id, section, score_json, created_at FROM tal_ielts_attempts ORDER BY created_at DESC LIMIT 30",
  ).map((row) => ({ ...row, score: JSON.parse(row.score_json) as unknown, score_json: undefined }));
  return c.json({ tests, attempts });
});

ieltsRoutes.get("/ielts/tests/:id", (c) => {
  const row = c.env.agent.services.db.one<{ id: string; section: string; title: string; content_json: string; created_at: string }>(
    "SELECT * FROM tal_ielts_tests WHERE id = ?", c.req.param("id"),
  );
  if (!row) throw new AppError("NOT_FOUND", "Practice test not found.");
  const content = JSON.parse(row.content_json) as PracticeTest;
  return c.json({ test: { id: row.id, section: row.section, title: row.title, content: publicContent(content), created_at: row.created_at } });
});

ieltsRoutes.post("/ielts/tests/generate", async (c) => {
  const input = await body(c, generateSchema);
  const agent = c.env.agent;
  const services = agent.services;
  const settings = services.settings.get();
  const provider = await agent.resolveAIProvider("chat");
  if (!provider) throw new AppError("AI_UNAVAILABLE", "Configure an AI provider in Settings → AI before generating IELTS practice.");
  if (!services.usage.reserveAi(settings.limits)) throw new AppError("AI_LIMIT_REACHED", "Your daily AI request limit has been reached. Try again after the daily reset.");
  const sectionGuidance: Record<typeof input.section, string> = {
    reading: "Create one original Academic Reading mini-practice with one academic-style passage and 10 objectively answerable questions. Use a balanced mix of multiple choice and short answer. Questions must test main ideas, detail, inference, writer claims and vocabulary in context. Every answer and explanation must be supported by the passage. Never use True/False/Not Given unless the distinction is unambiguous.",
    listening: "Create one original IELTS Listening mini-practice with a natural, coherent audio script and 10 questions. The script must contain all information needed. Use a mix of multiple choice and short-answer questions. Do not rely on sound effects, accents or pronunciation to make an answer possible. The browser may read the script aloud, so make it natural spoken English.",
    writing: "Create ONE original IELTS Academic Writing task. Task 1: describe a chart/table/process/map, include compact data or diagram details, allow about 20 minutes and state at least 150 words. Task 2: essay question, allow about 40 minutes and state at least 250 words. Clearly identify which task it is. Do not provide a model answer or grading hints. questions must be an empty array.",
    speaking: "Create an original IELTS Speaking simulation with Part 1, Part 2 cue card and Part 3 discussion prompts. Include one minute preparation and up to two minutes for Part 2. questions must be an empty array.",
  };
  const system = [
    "You are an expert IELTS Academic test-material writer. Create ORIGINAL practice material, not copied or closely paraphrased from real, recalled, copyrighted or published IELTS tests.",
    "Return one valid JSON object only. No markdown fences, commentary, answer key outside JSON, or extra properties.",
    "The practice difficulty requested is band range " + input.difficulty + ". This is a difficulty target, not a promised candidate score.",
    sectionGuidance[input.section],
    "For reading/listening questions: provide 10 questions maximum; use stable ids q1..q10; choice questions must have 3-4 plausible options; short answers must be answerable in no more than three words where appropriate. Provide one unambiguous canonical answer, optional accepted variants, and a concise evidence-based explanation. Distractors must not also be correct.",
    "Do not fabricate official IELTS materials, official score conversions, or official examiner status. Avoid trick questions, ambiguous paraphrases, culturally narrow assumptions and knowledge that is not in the stimulus.",
    "Output schema: {title:string,instructions:string[],passage?:string,audio_script?:string,task_prompt?:string,speaking_parts?:[{part:1|2|3,prompts:string[]}],questions:[{id:string,prompt:string,type:'choice'|'short',options?:string[],answer:string,accepted?:string[],explanation:string}]}",
  ].join("\n\n");
  try {
    const result = await provider.generate({
      system,
      messages: [{ role: "user", content: JSON.stringify({ section: input.section, difficulty: input.difficulty, focus: input.focus }) }],
      maxOutputTokens: IELTS_GENERATE_TOKENS,
      temperature: 0.35,
      responseFormat: "json_object",
      signal: AbortSignal.timeout(IELTS_TIMEOUT_MS),
    });
    services.usage.record(result.usage);
    const parsed = generatedTestSchema.safeParse(parseJson(result.text));
    if (!parsed.success) throw new AppError("AI_UNAVAILABLE", "The AI generated an incomplete or invalid IELTS practice set. Please try again.");
    const content: PracticeTest = { section: input.section, ...parsed.data };
    if ((input.section === "reading" && !content.passage) || (input.section === "listening" && !content.audio_script) ||
      (input.section === "writing" && !content.task_prompt) || (input.section === "speaking" && !content.speaking_parts?.length) ||
      ((input.section === "reading" || input.section === "listening") && content.questions.length < 8)) {
      throw new AppError("AI_UNAVAILABLE", "The generated practice set did not meet the required IELTS structure. Please try again.");
    }
    if (input.section === "reading" || input.section === "listening") {
      const ids = content.questions.map((question) => question.id);
      const invalidQuestion = content.questions.some((question) => {
        if (question.type !== "choice") return false;
        const options = question.options ?? [];
        const normalizedOptions = options.map(normalizeAnswer);
        return normalizedOptions.some((option) => !option) ||
          new Set(normalizedOptions).size !== normalizedOptions.length ||
          normalizedOptions.filter((option) => option === normalizeAnswer(question.answer)).length !== 1;
      });
      if (new Set(ids).size !== ids.length || invalidQuestion) {
        throw new AppError("AI_UNAVAILABLE", "The generated answer key, options or question identifiers were inconsistent. Please generate another set.");
      }
    }
    const id = crypto.randomUUID();
    const createdAt = new Date().toISOString();
    services.db.run("INSERT INTO tal_ielts_tests (id, section, title, content_json, created_at) VALUES (?, ?, ?, ?, ?)",
      id, input.section, content.title, JSON.stringify(content), createdAt);
    services.db.run("DELETE FROM tal_ielts_tests WHERE id NOT IN (SELECT id FROM tal_ielts_tests ORDER BY created_at DESC LIMIT 50)");
    services.activity.record("ielts.test_generated", `Generated IELTS ${input.section} practice: ${content.title}`);
    return c.json({ test: { id, section: input.section, title: content.title, content: publicContent(content), created_at: createdAt } }, 201);
  } catch (error) {
    services.usage.increment({ ai_errors: 1 });
    throw error;
  }
});

ieltsRoutes.post("/ielts/tests/:id/submit", async (c) => {
  const input = await body(c, answerSchema, 32 * 1024);
  const db = c.env.agent.services.db;
  const row = db.one<{ id: string; section: string; title: string; content_json: string }>(
    "SELECT id, section, title, content_json FROM tal_ielts_tests WHERE id = ?", c.req.param("id"),
  );
  if (!row) throw new AppError("NOT_FOUND", "Practice test not found.");
  const test = JSON.parse(row.content_json) as PracticeTest;
  const createdAt = new Date().toISOString();
  let score: Record<string, unknown>;
  if (row.section === "reading" || row.section === "listening") {
    const details = test.questions.map((question) => {
      const submitted = input.answers[question.id] ?? "";
      const correct = isIeltsAnswerCorrect(submitted, question.answer, question.accepted ?? []);
      return { question_id: question.id, submitted, correct_answer: question.answer, correct, explanation: question.explanation };
    });
    const raw = details.filter((item) => item.correct).length;
    score = {
      kind: "objective", raw_score: raw, total: test.questions.length,
      practice_percentage: Math.round(raw / Math.max(1, test.questions.length) * 100),
      note: "This is a short practice set. It is not a full 40-question IELTS section, so no IELTS band is estimated.",
      details,
    };
  } else {
    const settings = c.env.agent.services.settings.get();
    if (!input.response_text.trim()) throw new ValidationError("Write or paste your response before submitting.");
    const provider = await c.env.agent.resolveAIProvider("chat");
    if (!provider) throw new AppError("AI_UNAVAILABLE", "Configure an AI provider before requesting AI grading.");
    if (!c.env.agent.services.usage.reserveAi(settings.limits)) throw new AppError("AI_LIMIT_REACHED", "Your daily AI request limit has been reached. Your response has not been graded.");
    const isWriting = row.section === "writing";
    const system = [
      "You are a cautious IELTS Academic practice assessor. You are NOT an official IELTS examiner and must not claim to provide an official score.",
      "Apply the published IELTS public band descriptors consistently. Assess only evidence present in the candidate response; do not reward length, fancy vocabulary, memorised templates or unsupported claims.",
      isWriting
        ? "Assess the one supplied IELTS Academic Writing task against four criteria: Task Achievement (Task 1) or Task Response (Task 2), Coherence and Cohesion, Lexical Resource, Grammatical Range and Accuracy. Give each a band from 0 to 9 in 0.5 increments. Use the supplied response_word_count and official minimums: Task 1 is at least 150 words and Task 2 is at least 250 words. A short response may lack sufficient evidence and development; reflect that under Task Achievement/Response, but do not apply a simplistic automatic band penalty based on word count alone. A response that misses the task or is underdeveloped must not receive a high band merely for fluent grammar."
        : "This is a TEXT TRANSCRIPT of a speaking response, not audio. Assess only Fluency and Coherence as reflected in discourse organisation, Lexical Resource, and Grammatical Range and Accuracy. Do not include pronunciation in the scored criteria; the backend will show it as unassessed. Do not infer accent, pronunciation, pace, hesitation or audio fluency from text. Do not provide an overall Speaking band estimate.",
      "For every assessed criterion, quote a short exact substring from the candidate response as evidence; never invent or paraphrase a quotation. Explain the band decision using descriptor-level reasoning. Identify the most consequential improvements. Be conservative where evidence is insufficient.",
      "Use exact criterion names: writing uses task_achievement_or_response, coherence_and_cohesion, lexical_resource, grammatical_range_and_accuracy; speaking uses fluency_and_coherence, lexical_resource, grammatical_range_and_accuracy. Numeric bands must be 0–9 in 0.5 increments.",
      "Return JSON only: {assessed_criteria:[{name:string,band:number,evidence:string,reason:string,improvement:string}],summary:string,priority_improvements:string[]}. For speaking, return exactly the three text-assessable criteria; omit pronunciation because audio is required. Do not return an overall band.",
    ].join("\n\n");
    try {
      const result = await provider.generate({
        system,
        messages: [{ role: "user", content: JSON.stringify({ section: row.section, task: test.task_prompt ?? test.speaking_parts, response: input.response_text, response_word_count: input.response_text.trim().split(/\s+/).filter(Boolean).length }) }],
        maxOutputTokens: IELTS_ASSESS_TOKENS,
        temperature: 0,
        responseFormat: "json_object",
        signal: AbortSignal.timeout(IELTS_TIMEOUT_MS),
      });
      c.env.agent.services.usage.record(result.usage);
      const parsedResult = assessmentSchema.safeParse(parseJson(result.text));
      if (!parsedResult.success) throw new AppError("AI_UNAVAILABLE", "The AI assessment did not match the required scoring format. Please retry.");
      const parsed = parsedResult.data;
      const expected = isWriting
        ? ["task_achievement_or_response", "coherence_and_cohesion", "lexical_resource", "grammatical_range_and_accuracy"]
        : ["fluency_and_coherence", "lexical_resource", "grammatical_range_and_accuracy"];
      const criteria = parsed.assessed_criteria;
      const byName = new Map(criteria.map((item) => [item.name, item] as const));
      if (criteria.length !== expected.length || new Set(criteria.map((item) => item.name)).size !== expected.length ||
          expected.some((name) => !byName.has(name))) {
        throw new AppError("AI_UNAVAILABLE", "The AI assessment did not return each required IELTS criterion exactly once. Please retry.");
      }
      const normalizedResponse = normalizeAnswer(input.response_text);
      if (criteria.some((item) => !normalizedResponse.includes(normalizeAnswer(item.evidence)))) {
        throw new AppError("AI_UNAVAILABLE", "The AI assessment included evidence that could not be verified in your response. Please retry the assessment.");
      }
      const normalizedCriteria: Array<{ name: string; band: number | null; evidence: string; reason: string; improvement: string }> = expected.map((name) => byName.get(name)!);
      if (!isWriting) normalizedCriteria.push({
        name: "pronunciation", band: null, evidence: "",
        reason: "Pronunciation cannot be assessed from a text transcript; actual audio is required.",
        improvement: "Use an audio-based assessment or a qualified speaking tutor for pronunciation feedback.",
      });
      const average = normalizedCriteria.filter((item) => typeof item.band === "number")
        .reduce((sum, item) => sum + Number(item.band), 0) / expected.length;
      score = {
        kind: "ai_rubric", assessed_criteria: normalizedCriteria,
        task_estimated_band: isWriting ? Math.round(average * 2) / 2 : null,
        summary: parsed.summary, priority_improvements: parsed.priority_improvements,
        disclaimer: isWriting
          ? "AI estimate for this single writing task only, not a full IELTS Writing section score or official result."
          : "Transcript-based feedback only. Pronunciation and an overall IELTS Speaking band cannot be assessed without audio.",
      };
    } catch (error) {
      c.env.agent.services.usage.increment({ ai_errors: 1 });
      throw error;
    }
  }
  const id = crypto.randomUUID();
  db.run("INSERT INTO tal_ielts_attempts (id, test_id, section, answers_json, score_json, created_at) VALUES (?, ?, ?, ?, ?, ?)",
    id, row.id, row.section, JSON.stringify(input), JSON.stringify(score), createdAt);
  db.run("DELETE FROM tal_ielts_attempts WHERE id NOT IN (SELECT id FROM tal_ielts_attempts ORDER BY created_at DESC LIMIT 200)");
  c.env.agent.services.activity.record("ielts.attempt_submitted", `Submitted IELTS ${row.section} practice: ${row.title}`);
  return c.json({ attempt: { id, test_id: row.id, section: row.section, score, created_at: createdAt } }, 201);
});


const importedAssessmentInputSchema = z.object({
  section: z.enum(["writing", "speaking"]),
  task_prompt: z.string().trim().min(10).max(6_000),
  response_text: z.string().trim().min(30).max(30_000),
});

ieltsRoutes.post("/ielts/imported/assess", async (c) => {
  const input = await body(c, importedAssessmentInputSchema, 40 * 1024);
  const services = c.env.agent.services;
  const settings = services.settings.get();
  const provider = await c.env.agent.resolveAIProvider("chat");
  if (!provider) throw new AppError("AI_UNAVAILABLE", "Configure an AI provider before requesting imported-test feedback.");
  if (!services.usage.reserveAi(settings.limits)) {
    throw new AppError("AI_LIMIT_REACHED", "Your daily AI request limit has been reached. Your local attempt is still saved.");
  }

  const isWriting = input.section === "writing";
  const system = [
    "You are a cautious IELTS Academic practice assessor. You are NOT an official IELTS examiner and must not claim to provide an official score.",
    "Apply the published IELTS public band descriptors consistently. Assess only evidence present in the candidate response; do not reward length, fancy vocabulary, memorised templates or unsupported claims.",
    isWriting
      ? "Assess the supplied single IELTS Academic Writing task against four criteria: Task Achievement (Task 1) or Task Response (Task 2), Coherence and Cohesion, Lexical Resource, Grammatical Range and Accuracy. Give each a band from 0 to 9 in 0.5 increments. Consider the task wording, coverage, development and response_word_count. A short or underdeveloped answer may lack sufficient evidence; do not apply a simplistic automatic band penalty based on word count alone."
      : "This is a TEXT TRANSCRIPT or written notes for a speaking practice response, not audio. Assess only Fluency and Coherence as reflected in discourse organisation, Lexical Resource, and Grammatical Range and Accuracy. Do not include pronunciation in the scored criteria; it will be shown as unassessed. Do not infer accent, pronunciation, pace, hesitation or spoken fluency from text. Do not provide an overall Speaking band estimate.",
    "For every assessed criterion, quote a short exact substring from the candidate response as evidence; never invent or paraphrase a quotation. Explain the band decision using descriptor-level reasoning. Identify the most consequential improvements. Be conservative where evidence is insufficient.",
    "Use exact criterion names: writing uses task_achievement_or_response, coherence_and_cohesion, lexical_resource, grammatical_range_and_accuracy; speaking uses fluency_and_coherence, lexical_resource, grammatical_range_and_accuracy. Numeric bands must be 0–9 in 0.5 increments.",
    "Return JSON only: {assessed_criteria:[{name:string,band:number,evidence:string,reason:string,improvement:string}],summary:string,priority_improvements:string[]}. For speaking, return exactly the three text-assessable criteria; omit pronunciation because audio is required. Do not return an overall band.",
  ].join("\n\n");

  try {
    const result = await provider.generate({
      system,
      messages: [{
        role: "user",
        content: JSON.stringify({
          section: input.section,
          task: input.task_prompt,
          response: input.response_text,
          response_word_count: input.response_text.split(/\s+/).filter(Boolean).length,
        }),
      }],
      maxOutputTokens: IELTS_ASSESS_TOKENS,
      temperature: 0,
      responseFormat: "json_object",
      signal: AbortSignal.timeout(IELTS_TIMEOUT_MS),
    });
    services.usage.record(result.usage);
    const parsedResult = assessmentSchema.safeParse(parseJson(result.text));
    if (!parsedResult.success) {
      throw new AppError("AI_UNAVAILABLE", "The AI assessment did not match the required scoring format. Please retry.");
    }
    const expected = isWriting
      ? ["task_achievement_or_response", "coherence_and_cohesion", "lexical_resource", "grammatical_range_and_accuracy"]
      : ["fluency_and_coherence", "lexical_resource", "grammatical_range_and_accuracy"];
    const criteria = parsedResult.data.assessed_criteria;
    const byName = new Map(criteria.map((item) => [item.name, item] as const));
    if (criteria.length !== expected.length || new Set(criteria.map((item) => item.name)).size !== expected.length ||
        expected.some((name) => !byName.has(name))) {
      throw new AppError("AI_UNAVAILABLE", "The AI assessment did not return each required IELTS criterion exactly once. Please retry.");
    }
    const normalizedResponse = normalizeAnswer(input.response_text);
    if (criteria.some((item) => !normalizedResponse.includes(normalizeAnswer(item.evidence)))) {
      throw new AppError("AI_UNAVAILABLE", "The AI assessment included evidence that could not be verified in your response. Please retry.");
    }
    const assessedCriteria: Array<{ name: string; band: number | null; evidence: string; reason: string; improvement: string }> =
      expected.map((name) => byName.get(name)!);
    if (!isWriting) assessedCriteria.push({
      name: "pronunciation",
      band: null,
      evidence: "",
      reason: "Pronunciation cannot be assessed from a text transcript; actual audio is required.",
      improvement: "Use an audio-based assessment or a qualified speaking tutor for pronunciation feedback.",
    });
    const average = assessedCriteria.filter((item) => typeof item.band === "number")
      .reduce((sum, item) => sum + Number(item.band), 0) / expected.length;
    const assessment = {
      kind: "ai_rubric",
      assessed_criteria: assessedCriteria,
      task_estimated_band: isWriting ? Math.round(average * 2) / 2 : null,
      summary: parsedResult.data.summary,
      priority_improvements: parsedResult.data.priority_improvements,
      disclaimer: isWriting
        ? "AI estimate for this single imported writing task only, not a full IELTS Writing section score or official result."
        : "Transcript-based feedback only. Pronunciation and an overall IELTS Speaking band cannot be assessed without audio.",
    };
    services.activity.record("ielts.imported_assessed", `Requested imported IELTS ${input.section} feedback`);
    return c.json({ assessment });
  } catch (error) {
    services.usage.increment({ ai_errors: 1 });
    throw error;
  }
});
