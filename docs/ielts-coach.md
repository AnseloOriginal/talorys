# Talorys IELTS Coach

## Scope and product claims

IELTS Coach creates original Academic IELTS-style practice, marks objective Reading/Listening answers deterministically, and provides AI-assisted feedback for Writing and Speaking transcripts. It is a study tool, not an IELTS test provider, official examiner, or score predictor. Never label an AI estimate as an official IELTS result.

The first release creates short practice sets (not complete official-length mock exams). Reading and Listening mini-sets are not converted into IELTS bands. A real section contains 40 questions; only a complete, calibrated 40-question section may display an indicative raw-score conversion.

## Official examination structure

Academic IELTS has four components:
- Listening: 4 parts, 40 questions, about 30 minutes.
- Academic Reading: 3 passages, 40 questions, 60 minutes.
- Academic Writing: 60 minutes; Task 1 and Task 2. Task 2 has twice the weight of Task 1.
- Speaking: 3 parts, 11–14 minutes.

Sources (reviewed 2026-12-28):
- IELTS scoring in detail: https://ielts.org/take-a-test/your-results/ielts-scoring-in-detail
- IDP Academic format: https://ielts.idp.com/about/which-test-do-i-take/academic
- British Council assessment criteria: https://takeielts.britishcouncil.org/results/how-is-ielts-assessed

## Objective scoring

Reading and Listening use one mark per correct answer, maximum 40 in a full section. This first release generates 8–10 question mini-practice sets. It reports raw score and percentage only; it intentionally does not extrapolate a band from a short set.

Official IELTS states raw-score conversions can vary slightly by test version. If a future full mock mode adds indicative conversions, maintain separate Academic Reading and Listening tables and label them approximate. Do not hardcode a single conversion as an official universal rule.

## Writing rubric

AI grading must separately assess:
1. Task Achievement (Task 1) or Task Response (Task 2)
2. Coherence and Cohesion
3. Lexical Resource
4. Grammatical Range and Accuracy

The four criteria are equally weighted within each task. Task 2 contributes twice as much as Task 1 to the Writing result. The current release grades a single task response and therefore shows criterion feedback, not a full Writing section band.

## Speaking rubric

The official criteria are:
1. Fluency and Coherence
2. Lexical Resource
3. Grammatical Range and Accuracy
4. Pronunciation

The first release accepts a typed transcript only. It can assess the first three criteria as transcript-based proxies, but MUST NOT assess pronunciation or issue an overall Speaking band. Future audio assessment must use actual audio and a validated speech pipeline; transcript text alone cannot establish pronunciation, pace, hesitation or intelligibility.

## AI examiner instruction policy

The backend sends explicit instructions to:
- Apply the public IELTS band descriptors, not generic English-teacher preferences.
- Score each criterion independently, in 0.5 increments.
- Cite exact response evidence and explain the descriptor match.
- Penalise task misinterpretation, incomplete coverage, unsupported claims and memorised templates.
- Avoid rewarding unnecessarily ornate vocabulary.
- Distinguish evidence from inference and disclose uncertainty.
- Never invent candidate errors or claim official examiner status.
- Return schema-validated JSON only.

Every generated practice item must be original, unambiguous, answerable from its supplied stimulus, and accompanied by an answer key and explanation. Do not scrape or reproduce copyrighted live IELTS papers or question banks.

## Architecture

- Cloudflare Durable Object SQLite stores generated tests and attempts.
- Existing Talorys provider routing (Workers AI, Groq, Gemini, Claude) is reused.
- Existing daily AI request budget is reserved before every generation or grading call.
- Objective answer marking is deterministic; AI is not asked to grade objective items.
- Browser speech synthesis is a convenience for listening-script playback, not an authentic IELTS recording.
- The current version uses the existing authenticated API. It does not send test data to third-party storage.

## Open-source design references

These repositories informed interaction and product patterns, not assessment validity:
- https://github.com/TuuuuTuu/ielts-speaking-practice — offline-first speaking practice, Part 1/2/3 timers, answer/material bank.
- https://github.com/ChengChenNO1/IELTS-Writing-Examiner-Lab — rubric-locked writing practice, charts, local scoring and optional AI grading.
- https://github.com/lengvietcuong/examinai — AI writing assessment, speaking simulation and curated IELTS knowledge assistant.

Their README claims are project documentation, not independent evidence that their AI scores match certified examiner scores.

## Validation required before claiming score accuracy

Build a private benchmark set of consented essays and speaking samples with human examiner ratings. Include examples around each half-band, each criterion, task types and common error profiles. Track:
- exact agreement and within-half-band agreement by criterion;
- mean absolute error and systematic over/under-scoring;
- inter-run consistency at temperature 0;
- invalid JSON/schema rates;
- scoring drift across model/provider changes.

Do not tune prompts against copyrighted exam content. Do not publish accuracy claims without a sufficiently large, representative, independently rated benchmark.


## Official free resource library

The IELTS Coach UI includes a curated directory of free official preparation resources from IELTS Partners, the British Council and IDP. It stores publisher names, descriptions, categories and canonical external links only. Selecting a resource opens the publisher's website in a new tab; Talorys does not crawl, scrape, mirror or automatically download protected questions, PDFs, recordings or answer keys.

The IELTS Partners' copyright statement says website materials are owned or licensed by the partners. Personal, non-commercial use is subject to the copyright notice and any material-specific restrictions; republishing on another website, modifying materials or using them commercially may require written permission. The links below lead to the publishers, which control availability and access requirements.

Official free resource links included in the app (reviewed 2026-12-28):
- IELTS Academic sample test questions: https://www.ielts.org/take-a-test/preparation-resources/sample-test-questions/academic-test
- British Council IELTS Academic practice: https://takeielts.britishcouncil.org/prepare/ielts-free-practice-mock-tests/academic
- British Council computer familiarisation test: https://takeielts.britishcouncil.org/prepare/ielts-free-practice-mock-tests/ielts-familiarisation-test
- IDP IELTS practice materials: https://ielts.idp.com/about/ielts-practice-materials
- IDP Academic Listening practice: https://ielts.idp.com/about/ielts-academic-preparation/ielts-academic-listening
- IDP free practice tests: https://ielts.idp.com/prepare/article-free-practice-tests/
- Official IELTS scoring: https://ielts.org/take-a-test/your-results/ielts-scoring-in-detail
- British Council assessment criteria: https://takeielts.britishcouncil.org/results/how-is-ielts-assessed

## Personal imported-test workspace

The IELTS page also supports user-selected PDF practice papers and optional audio recordings for private, device-local practice.

- Supported files: up to six PDFs (20 MB each) and one audio file (60 MB) per imported test.
- Each imported set is assigned a section, time limit and (for Reading/Listening) question count. The test runner embeds the PDF, plays the selected audio file, displays a countdown and saves answers while the user works.
- Imported documents, audio, answer keys and attempts are stored in a separate browser IndexedDB database. File bytes and imported answer content are not sent to the Talorys API or AI providers. Storage is local to that browser profile and device; clearing site data or using a different browser/device can remove or hide the imports.
- Reading/Listening can be marked locally when the user provides a numbered answer key (one entry per line, e.g. `1 = B`). Only keyed answers are counted. This reports the correct count among the supplied key entries; it does not convert the result into an IELTS band.
- Writing responses and Speaking notes/transcripts are saved locally. An optional Request AI feedback action is available after an attempt: the user must supply the task prompt and explicitly request grading. Only that prompt and the typed response are sent to the authenticated Talorys API and configured AI provider, under the existing daily AI request budget; imported PDFs and audio files are never sent. Writing feedback is for one task only. Speaking feedback is transcript-based, excludes pronunciation and does not produce an overall Speaking band. The runner does not record speech.
- The runner does not extract text from PDFs, alter publisher files, fetch materials from official websites, or reproduce publisher-specific test interfaces. The user previews the original PDF in the browser and enters answers in Talorys' separate answer sheet.
- Users are responsible for verifying they are permitted to make and store a personal copy of each file. The feature does not grant a licence or override publisher conditions. Only import material you are authorised to use.

The test timer is an in-app practice aid, not an official IELTS test delivery environment. Imported-test results are personal practice records and must never be described as official IELTS scores or validated band estimates.
