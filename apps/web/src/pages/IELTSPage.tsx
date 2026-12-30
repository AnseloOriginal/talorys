import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { BookOpen, Headphones, Mic, PenLine, Sparkles, Volume2, RefreshCw } from "lucide-react";
import { Button, ErrorNotice, PageHeader, Spinner } from "../components/ui";
import { api } from "../lib/api";
import { Collapsible } from "../components/Collapsible";
import { IELTSResourceLibrary } from "../components/IELTSResourceLibrary";
import { IELTSImportedPractice } from "../components/IELTSImportedPractice";

type Section = "reading" | "listening" | "writing" | "speaking";
type Question = { id: string; prompt: string; type: "choice" | "short"; options?: string[] };
type PracticeTest = { id: string; section: Section; title: string; content: { instructions: string[]; passage?: string; audio_script?: string; task_prompt?: string; speaking_parts?: {part:number;prompts:string[]}[]; questions: Question[] }; created_at: string };
type Attempt = { id:string; test_id:string; section:Section; score: Record<string,unknown>; created_at:string };
type TestSummary = { id:string; section:Section; title:string; created_at:string };
const sections: {id:Section;label:string;description:string;icon:typeof BookOpen}[] = [
  {id:"reading",label:"Reading",description:"Academic passages and comprehension questions",icon:BookOpen},
  {id:"listening",label:"Listening",description:"Listen to an original spoken script and answer questions",icon:Headphones},
  {id:"writing",label:"Writing",description:"Academic Task 1 or Task 2 with AI rubric feedback",icon:PenLine},
  {id:"speaking",label:"Speaking",description:"Practise Parts 1, 2 and 3 using a response transcript",icon:Mic},
];

export default function IELTSPage() {
  const [section,setSection]=useState<Section>("reading");
  const [view,setView]=useState<"practice"|"own"|"resources">("practice");
  const [difficulty,setDifficulty]=useState("6-7");
  const [focus,setFocus]=useState("");
  const [test,setTest]=useState<PracticeTest|null>(null);
  const [answers,setAnswers]=useState<Record<string,string>>({});
  const [response,setResponse]=useState("");
  const [result,setResult]=useState<Record<string,unknown>|null>(null);
  const [openingId,setOpeningId]=useState<string|null>(null);
  const [openError,setOpenError]=useState<Error|null>(null);
  const qc=useQueryClient();
  const history=useQuery({queryKey:["ielts-history"],queryFn:()=>api<{tests:TestSummary[];attempts:Attempt[]}>("/ielts")});
  const generate=useMutation({
    mutationFn:()=>api<{test:PracticeTest}>("/ielts/tests/generate",{method:"POST",body:{section,difficulty,focus}}),
    onSuccess:r=>{setTest(r.test);setAnswers({});setResponse("");setResult(null);void qc.invalidateQueries({queryKey:["ielts-history"]});},
  });
  const submit=useMutation({
    mutationFn:()=>api<{attempt:Attempt}>(`/ielts/tests/${test!.id}/submit`,{method:"POST",body:{answers,response_text:response}}),
    onSuccess:r=>{setResult(r.attempt.score);void qc.invalidateQueries({queryKey:["ielts-history"]});},
  });
  const openTest=async(id:string)=>{setOpeningId(id);setOpenError(null);try{const r=await api<{test:PracticeTest}>(`/ielts/tests/${id}`);setTest(r.test);setSection(r.test.section);setAnswers({});setResponse("");setResult(null);}catch(error){setOpenError(error instanceof Error?error:new Error(String(error)));}finally{setOpeningId(null);}};
  const current=sections.find(s=>s.id===section)!;
  const objective=section==="reading"||section==="listening";
  const canSubmit=objective?Boolean(test?.content.questions.some(q=>(answers[q.id]??"").trim())):response.trim().length>0;
  const scoreDetails=useMemo(()=>Array.isArray(result?.details)?result.details as {question_id:string;correct:boolean;correct_answer:string;explanation:string}[]:[],[result]);
  const speak=()=>{if(!test?.content.audio_script||!("speechSynthesis" in window))return;window.speechSynthesis.cancel();const utterance=new SpeechSynthesisUtterance(test.content.audio_script);utterance.rate=0.92;window.speechSynthesis.speak(utterance);};
  return <div className="mx-auto w-full max-w-5xl px-4 py-8 md:px-8">
    <PageHeader title="IELTS Coach" description="Original IELTS Academic practice, objective marking and AI-assisted feedback. AI estimates are not official IELTS scores." />
    <div role="tablist" className="mb-4 flex gap-1 overflow-x-auto rounded-lg bg-muted p-1">
      {([["practice","Practice"],["own","My tests"],["resources","Resources"]] as const).map(([id,label])=><button key={id} type="button" role="tab" aria-selected={view===id} onClick={()=>setView(id)} className={`flex-1 whitespace-nowrap rounded-md px-3 py-1.5 text-sm font-medium ${view===id?"bg-surface shadow-sm":"text-fg-muted"}`}>{label}</button>)}
    </div>
    <div hidden={view!=="practice"}>
    <section className="mb-4 grid grid-cols-2 gap-2 lg:grid-cols-4">
      {sections.map(item=>{const Icon=item.icon;return <button key={item.id} type="button" onClick={()=>{setSection(item.id);setTest(null);setResult(null);}} className={`flex items-center gap-2 rounded-xl border p-3 text-left transition-colors ${section===item.id?"border-accent bg-muted":"border-border bg-surface hover:bg-muted"}`}>
        <Icon className="h-4 w-4 shrink-0"/><span className="text-sm font-semibold">{item.label}</span>
      </button>;})}
    </section>
    <section className="mb-6 rounded-xl border border-border bg-surface p-4">
      <div className="flex flex-wrap items-center justify-between gap-3"><div><h2 className="font-semibold">Create a practice set</h2><p className="mt-1 text-sm text-fg-muted">{current.description}</p></div><Sparkles className="h-5 w-5 text-accent"/></div>
      <div className="mt-4 grid gap-3 sm:grid-cols-2">
        <label className="text-sm">Difficulty target<select value={difficulty} onChange={e=>setDifficulty(e.target.value)} className="mt-1 h-10 w-full rounded-lg border border-border bg-surface px-3"><option value="5-6">Band 5–6</option><option value="6-7">Band 6–7</option><option value="7-8">Band 7–8</option><option value="8-9">Band 8–9</option></select></label>
        <label className="text-sm">Topic focus (optional)<input value={focus} onChange={e=>setFocus(e.target.value)} maxLength={160} placeholder="e.g. environmental research" className="mt-1 h-10 w-full rounded-lg border border-border bg-surface px-3"/></label>
      </div>
      <div className="mt-4"><Button onClick={()=>generate.mutate()} loading={generate.isPending}><Sparkles className="h-4 w-4"/> Generate {current.label} practice</Button></div>
      {generate.isError&&<div className="mt-3"><ErrorNotice error={generate.error} onRetry={()=>generate.mutate()}/></div>}
    </section>
    {test&&<section className="space-y-4">
      <div className="rounded-xl border border-border bg-surface p-4"><div className="flex flex-wrap items-start justify-between gap-3"><div><p className="text-xs font-medium uppercase tracking-wide text-fg-muted">{test.section} practice · {difficulty} target</p><h2 className="mt-1 text-lg font-semibold">{test.title}</h2></div><Button size="sm" variant="outline" onClick={()=>generate.mutate()}><RefreshCw className="h-4 w-4"/> New set</Button></div>
        <ul className="mt-3 list-disc space-y-1 pl-5 text-sm text-fg-muted">{test.content.instructions.map((item,i)=><li key={i}>{item}</li>)}</ul>
      </div>
      {test.content.passage&&<article className="whitespace-pre-wrap rounded-xl border border-border bg-surface p-5 text-sm leading-7"><h3 className="mb-3 font-semibold">Reading passage</h3>{test.content.passage}</article>}
      {test.content.audio_script&&<section className="rounded-xl border border-border bg-surface p-4"><h3 className="font-semibold">Listening recording</h3><p className="mt-1 text-xs text-fg-muted">This practice uses browser text-to-speech, not an authentic IELTS recording.</p><Button size="sm" variant="outline" className="mt-3" onClick={speak}><Volume2 className="h-4 w-4"/> Play audio</Button></section>}
      {test.content.task_prompt&&<article className="whitespace-pre-wrap rounded-xl border border-border bg-surface p-5 text-sm leading-7"><h3 className="mb-3 font-semibold">Writing task</h3>{test.content.task_prompt}</article>}
      {test.content.speaking_parts?.map(part=><article key={part.part} className="rounded-xl border border-border bg-surface p-4"><h3 className="font-semibold">Speaking Part {part.part}</h3><ul className="mt-2 list-disc space-y-2 pl-5 text-sm">{part.prompts.map((prompt,i)=><li key={i}>{prompt}</li>)}</ul></article>)}
      {objective?<section className="space-y-3">{test.content.questions.map((q,i)=><article key={q.id} className="rounded-xl border border-border bg-surface p-4"><p className="text-xs text-fg-muted">Question {i+1}</p><h3 className="mt-1 font-medium">{q.prompt}</h3>{q.type==="choice"?<div className="mt-3 grid gap-2">{q.options?.map(option=><label key={option} className="flex items-start gap-2 rounded-lg border border-border p-3 text-sm"><input type="radio" name={q.id} checked={answers[q.id]===option} onChange={()=>setAnswers(old=>({...old,[q.id]:option}))}/>{option}</label>)}</div>:<input value={answers[q.id]??""} onChange={e=>setAnswers(old=>({...old,[q.id]:e.target.value}))} placeholder="Your answer" className="mt-3 h-10 w-full rounded-lg border border-border bg-surface px-3"/>}</article>)}</section>
      :<section className="rounded-xl border border-border bg-surface p-4"><label className="block text-sm font-medium">{section==="writing"?"Your written response":"Your speaking response transcript"}</label><textarea value={response} onChange={e=>setResponse(e.target.value)} rows={section==="writing"?18:10} maxLength={20000} placeholder={section==="writing"?"Write your response here...":"Speak your answers aloud, then enter a transcript here..."} className="mt-2 w-full rounded-lg border border-border bg-surface p-3 text-sm leading-6"/>{section==="speaking"&&<p className="mt-2 text-xs text-fg-muted">Pronunciation cannot be graded from text. This assessment will not issue an overall Speaking band.</p>}</section>}
      <Button disabled={!canSubmit||submit.isPending} loading={submit.isPending} onClick={()=>submit.mutate()}>Submit for marking</Button>
      {submit.isError&&<ErrorNotice error={submit.error} onRetry={()=>submit.mutate()}/>}
      {result&&<section className="space-y-3 rounded-xl border border-border bg-surface p-4"><h2 className="text-lg font-semibold">Assessment results</h2>{result.kind==="objective"?<><p className="text-2xl font-semibold">{String(result.raw_score)} / {String(result.total)}</p><p className="text-sm text-fg-muted">{String(result.practice_percentage)}% correct · {String(result.note)}</p>{scoreDetails.map(d=><article key={d.question_id} className="rounded-lg bg-muted p-3 text-sm"><p className="font-medium">{d.question_id}: {d.correct?"Correct":"Incorrect"}</p>{!d.correct&&<p className="mt-1">Answer: {d.correct_answer}</p>}<p className="mt-1 text-fg-muted">{d.explanation}</p></article>)}</>:<><p className="text-sm text-fg-muted">{String(result.disclaimer??"")}</p><p>{String(result.summary??"")}</p>{result.task_estimated_band!==null&&result.task_estimated_band!==undefined&&<p className="text-xl font-semibold">Estimated task band: {String(result.task_estimated_band)} <span className="text-xs font-normal text-fg-muted">(single task only)</span></p>}{Array.isArray(result.assessed_criteria)&&result.assessed_criteria.map((item,i)=>{const c=item as Record<string,unknown>;return <article key={i} className="rounded-lg bg-muted p-3"><div className="flex justify-between gap-2"><strong className="text-sm">{String(c.name).replaceAll("_"," ")}</strong><strong>{c.band===null?"Not assessed":String(c.band)}</strong></div><p className="mt-1 text-sm">{String(c.reason??"")}</p><p className="mt-1 text-xs text-fg-muted">Evidence: {String(c.evidence??"—")}</p><p className="mt-1 text-sm">Improve: {String(c.improvement??"")}</p></article>})}{Array.isArray(result.priority_improvements)&&<ul className="list-disc pl-5 text-sm">{(result.priority_improvements as string[]).map((v,i)=><li key={i}>{v}</li>)}</ul>}</>}</section>}
    </section>}
    <div className="mt-4"><Collapsible id="ielts-history" title="Saved sets and attempts"><div className="space-y-5 p-4"><div><h2 className="font-semibold">Saved practice sets</h2>{history.data?.tests.length?<ul className="mt-2 divide-y divide-border">{history.data.tests.map(item=><li key={item.id} className="flex items-center justify-between gap-3 py-3"><span className="min-w-0"><strong className="block truncate text-sm">{item.title}</strong><span className="text-xs capitalize text-fg-muted">{item.section} · {new Date(item.created_at).toLocaleDateString()}</span></span><Button size="sm" variant="outline" disabled={openingId===item.id} onClick={()=>void openTest(item.id)}>{openingId===item.id?"Opening…":"Open"}</Button></li>)}</ul>:<p className="mt-2 text-sm text-fg-muted">Generated practice sets will be saved here.</p>}{openError&&<div className="mt-2"><ErrorNotice error={openError} onRetry={()=>void history.refetch()}/></div>}</div><div><h2 className="font-semibold">Recent submissions</h2>{history.isLoading?<Spinner/>:history.isError?<ErrorNotice error={history.error} onRetry={()=>void history.refetch()}/>:!history.data?.attempts.length?<p className="mt-2 text-sm text-fg-muted">Your submitted practice attempts will appear here.</p>:<ul className="mt-2 divide-y divide-border">{history.data.attempts.map(a=><li key={a.id} className="flex items-center justify-between gap-3 py-3 text-sm"><span className="capitalize">{a.section} · {new Date(a.created_at).toLocaleDateString()}</span><span className="text-fg-muted">{a.score.kind==="objective"?String(a.score.raw_score)+"/"+String(a.score.total):"AI assessed"}</span></li>)}</ul>}</div></div></Collapsible></div>
    </div>
    <div hidden={view!=="own"}><IELTSImportedPractice /></div>
    <div hidden={view!=="resources"}><IELTSResourceLibrary /></div>
  </div>;
}
