"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.RE_EXPLANATION = exports.RE_ANSWER = exports.RE_OPTION_STANDARD = exports.RE_OPTION_LONE = exports.RE_QUESTION_START = exports.RE_BRACKET_URL = void 0;
exports.extractUrlsFromText = extractUrlsFromText;
exports.sanitizeUrl = sanitizeUrl;
exports.virtualSplit = virtualSplit;
exports.parseQuizText = parseQuizText;
exports.resolveAnswerWithOptions = resolveAnswerWithOptions;
exports.normalizeQuestionAnswers = normalizeQuestionAnswers;
exports.attachPassageContext = attachPassageContext;
exports.attachSectionContext = attachSectionContext;
exports.RE_BRACKET_URL = /\[(https?:\/\/[^\]]+)\]/g;
exports.RE_QUESTION_START = /^\d+[\.\)]\s/;
exports.RE_OPTION_LONE = /^[A-E][\.\)]?\s*$/;
exports.RE_OPTION_STANDARD = /^[A-E][\.\)]?\s+\S/;
exports.RE_ANSWER = /^Answer:\s*/i;
exports.RE_EXPLANATION = /^Explanation:\s*/i;
function extractUrlsFromText(text) {
    const matches = [...text.matchAll(exports.RE_BRACKET_URL)];
    return matches.map((m) => m[1].trim());
}
function sanitizeUrl(url) {
    if (!url)
        return "";
    return url.replace(/[\[\]]/g, "").trim();
}
/**
 * Splits raw DOCX text into logical lines where Word/Users might have merged them.
 */
function virtualSplit(text) {
    let s = text;
    // Split before option letters (A. B. etc)
    s = s.replace(/(\S)\s*([A-E][\.\)]\s+)/g, "$1\n$2");
    // Split before question numbers (1. 2. etc)
    s = s.replace(/([^,(=])\s*(\b\d+[\.\)]\s+)/g, "$1\n$2");
    // Split before Answer:/Explanation:
    s = s.replace(/(\S)\s*(Answer:\s*)/gi, "$1\n$2");
    s = s.replace(/(\S)\s*(Explanation:\s*)/gi, "$1\n$2");
    // Split before no-dot option letters (Case: D bringing -> D\nbringing)
    s = s.replace(/([a-z,\\.!\?])\s+([A-E]\s+[A-Z])/g, "$1\n$2");
    return s;
}
/**
 * Parses normalized text into an array of QuizQuestion objects.
 */
function parseQuizText(text) {
    const lines = text.split("\n").map(l => l.trim()).filter(Boolean);
    const questions = [];
    let current = null;
    let options = [];
    for (let line of lines) {
        if (exports.RE_QUESTION_START.test(line)) {
            // New question starts
            if (current) {
                current.options = options;
                questions.push(current);
            }
            const numMatch = line.match(/^(\d+)[\.\)]/);
            const num = numMatch ? parseInt(numMatch[1]) : undefined;
            current = {
                num,
                question: line.replace(exports.RE_QUESTION_START, "").trim(),
                options: [],
                images: [],
            };
            options = [];
            const urls = extractUrlsFromText(line);
            if (urls.length > 0) {
                current.images = urls.map(u => sanitizeUrl(u));
                current.url = current.images[0];
                // Remove bracketed URLs from the visible question text
                current.question = current.question.replace(exports.RE_BRACKET_URL, "").trim();
            }
        }
        else if (exports.RE_ANSWER.test(line)) {
            if (current)
                current.answer = line.replace(exports.RE_ANSWER, "").replace(/<\/?(?:b|i|u)>/gi, "").trim();
        }
        else if (exports.RE_EXPLANATION.test(line)) {
            if (current)
                current.explanation = line.replace(exports.RE_EXPLANATION, "").trim();
        }
        else if (exports.RE_OPTION_LONE.test(line)) {
            // Lone option letter (e.g. "D") — text is on the next line
            options.push("");
        }
        else if (exports.RE_OPTION_STANDARD.test(line)) {
            options.push(line.replace(/^[A-E][\.\)]?\s+/, "").trim());
        }
        else if (current) {
            if (options.length === 0) {
                // Continuation of question text
                const urls = extractUrlsFromText(line);
                if (urls.length > 0) {
                    if (!current.images)
                        current.images = [];
                    current.images.push(...urls.map(u => sanitizeUrl(u)));
                    if (!current.url)
                        current.url = current.images[0];
                    line = line.replace(exports.RE_BRACKET_URL, "").trim();
                }
                current.question = `${current.question} ${line}`.trim();
            }
            else {
                // Continuation of the last option (or filling in a lone-letter placeholder)
                if (options[options.length - 1] === "") {
                    options[options.length - 1] = line.trim();
                }
                else {
                    options[options.length - 1] += " " + line.trim();
                }
            }
        }
    }
    // Push final question
    if (current) {
        current.options = options;
        questions.push(current);
    }
    return normalizeQuestionAnswers(questions);
}
const OPTION_PREFIX_RE = /^\s*(?:\([A-Ea-e]\)|\[[A-Ea-e]\]|[A-Ea-e][\.)\:\-])\s+(?=\S)/;
function stripOptPrefix(val) {
    return String(val || "").replace(OPTION_PREFIX_RE, "").trim();
}
function resolveAnswerWithOptions(rawAnswer, options = []) {
    if (!rawAnswer)
        return "";
    const cleaned = String(rawAnswer).replace(/^Answer:\s*/i, "").trim();
    if (!cleaned)
        return "";
    const norm = (s) => stripOptPrefix(s).replace(/\s+/g, " ").trim().toLowerCase();
    const direct = options.find((opt) => norm(opt) === norm(cleaned));
    if (direct !== undefined) {
        return stripOptPrefix(direct) || String(direct).trim();
    }
    const letterMatch = cleaned.match(/^\(?([A-Ea-e])\)?[\.)\:]?$/) ||
        cleaned.match(/^option\s+\(?([A-Ea-e])\)?[\.)\:]?$/i);
    if (letterMatch) {
        const idx = letterMatch[1].toUpperCase().charCodeAt(0) - 65;
        if (options[idx] !== undefined) {
            return stripOptPrefix(options[idx]) || String(options[idx]).trim();
        }
    }
    return stripOptPrefix(cleaned) || cleaned;
}
function normalizeQuestionAnswers(questions) {
    return questions.map((q) => {
        const opts = Array.isArray(q?.options)
            ? q.options.map((o) => stripOptPrefix(String(o ?? "")) || String(o ?? "").trim())
            : q?.options;
        const answer = q?.answer
            ? resolveAnswerWithOptions(q.answer, Array.isArray(opts) ? opts : [])
            : q?.answer;
        return {
            ...q,
            options: opts,
            answer,
        };
    });
}
const PASSAGE_CONTEXT_TERMS = /\b(?:PASSAGE|COMPREHENSION|READING|REGISTER|CLOZE|EXTRACT|DIALOGUE|POEM|STORY|TEXT)\b/i;
/**
 * Copies shared passage text onto the questions in its section so it remains
 * available when students move between those questions.
 */
function attachPassageContext(text, questions) {
    const groups = [];
    let collectingPassage = false;
    let passageLines = [];
    let questionRange;
    let activeGroup;
    let questionOrdinal = 0;
    const closeGroup = () => {
        if (activeGroup) {
            activeGroup.endOrdinal = questionOrdinal;
            groups.push(activeGroup);
            activeGroup = undefined;
        }
    };
    const startPassage = (line) => {
        const previousRange = collectingPassage ? questionRange : undefined;
        closeGroup();
        collectingPassage = true;
        passageLines = [];
        const range = line.match(/\b(\d{1,3})\s*(?:[-–—]|to)\s*(\d{1,3})\b/i);
        questionRange = range
            ? [Number(range[1]), Number(range[2])]
            : previousRange;
    };
    const lines = text
        .replace(/\r\n?/g, "\n")
        .replace(/\u00a0/g, " ")
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean);
    for (const line of lines) {
        const sectionHeading = /^(?:SECTION|PART)\b/i.test(line);
        const standalonePassageHeading = line.length <= 100 &&
            /^(?:PASSAGE|TEXT|EXTRACT|COMPREHENSION|READING|REGISTER|CLOZE|DIALOGUE|POEM|STORY)\b/i.test(line);
        const passageHeading = PASSAGE_CONTEXT_TERMS.test(line) &&
            (sectionHeading ||
                standalonePassageHeading ||
                line === line.toLocaleUpperCase());
        if (sectionHeading) {
            const unassignedPassage = collectingPassage
                ? passageLines
                : [];
            const previousRange = collectingPassage ? questionRange : undefined;
            closeGroup();
            collectingPassage = passageHeading || unassignedPassage.length > 0;
            passageLines = unassignedPassage;
            const range = line.match(/\b(\d{1,3})\s*(?:[-–—]|to)\s*(\d{1,3})\b/i);
            questionRange =
                range && (passageHeading || unassignedPassage.length > 0)
                    ? [Number(range[1]), Number(range[2])]
                    : previousRange;
            continue;
        }
        if (standalonePassageHeading) {
            startPassage(line);
            continue;
        }
        const passageInstruction = /^(?:READ|USE|REFER TO|BASED ON|INSTRUCTIONS?|DIRECTIONS?|THE|THIS|FOLLOWING|ANSWER|FILL|COMPLETE|FROM|CHOOSE|SELECT|FOR QUESTIONS?)\b/i.test(line) && PASSAGE_CONTEXT_TERMS.test(line);
        if (passageInstruction) {
            startPassage(line);
            continue;
        }
        if (/^(?:PASSAGE|TEXT|EXTRACT)(?:\s+\d+)?\s*[:–—-]?\s*$/i.test(line)) {
            startPassage(line);
            continue;
        }
        const questionStart = line.match(/^(\d{1,3})[\.\)]\s+/);
        if (questionStart) {
            questionOrdinal += 1;
            if (collectingPassage) {
                const passage = passageLines.join("\n").trim();
                if (passage) {
                    activeGroup = {
                        text: passage,
                        startOrdinal: questionOrdinal,
                        endOrdinal: questionOrdinal,
                        questionRange,
                    };
                }
                collectingPassage = false;
                passageLines = [];
            }
            if (activeGroup)
                activeGroup.endOrdinal = questionOrdinal;
            continue;
        }
        if (collectingPassage) {
            if (/^(?:INSTRUCTIONS?|DIRECTIONS?|READ\b|ANSWER\b|FILL\b|COMPLETE\b|FROM\b|CHOOSE\b|SELECT\b|FOR QUESTIONS?\b)/i.test(line)) {
                continue;
            }
            passageLines.push(line);
        }
    }
    closeGroup();
    return questions.map((question, index) => {
        const ordinal = index + 1;
        const questionNumber = Number(question.num ?? ordinal);
        const group = groups.find((candidate) => candidate.questionRange
            ? questionNumber >= candidate.questionRange[0] &&
                questionNumber <= candidate.questionRange[1]
            : ordinal >= candidate.startOrdinal &&
                ordinal <= candidate.endOrdinal);
        return group ? { ...question, passage: group.text } : question;
    });
}
/**
 * Preserves section headings and directions with every question in that section.
 */
function attachSectionContext(text, questions) {
    const groups = [];
    const globalInstructions = [];
    let parentSection = "";
    let parentInstructions = [];
    let partStarted = false;
    let activeGroup;
    let questionOrdinal = 0;
    const closeGroup = () => {
        if (activeGroup) {
            if (activeGroup.startOrdinal > 0)
                groups.push(activeGroup);
            activeGroup = undefined;
        }
    };
    const getRange = (line) => {
        const range = line.match(/\b(\d{1,3})\s*(?:[-–—]|to)\s*(\d{1,3})\b/i);
        return range ? [Number(range[1]), Number(range[2])] : undefined;
    };
    const lines = text
        .replace(/\r\n?/g, "\n")
        .replace(/\u00a0/g, " ")
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean);
    for (const line of lines) {
        const isSection = /^SECTION\b/i.test(line);
        const isPart = /^PART\b/i.test(line);
        if (isSection || isPart) {
            closeGroup();
            if (isSection) {
                parentSection = line;
                parentInstructions = [];
                partStarted = false;
                activeGroup = {
                    lines: [line],
                    startOrdinal: 0,
                    endOrdinal: 0,
                    questionRange: getRange(line),
                };
            }
            else {
                partStarted = true;
                activeGroup = {
                    lines: [
                        ...(parentSection ? [parentSection] : []),
                        ...parentInstructions,
                        line,
                    ],
                    startOrdinal: 0,
                    endOrdinal: 0,
                    questionRange: getRange(line),
                };
            }
            continue;
        }
        const isInstruction = /^(?:INSTRUCTIONS?|DIRECTIONS?|READ\b|USE\b|REFER TO\b|BASED ON\b|ANSWER\b|FILL\b|COMPLETE\b|FROM\b|CHOOSE\b|SELECT\b|FOR QUESTIONS?\b)/i.test(line);
        if (isInstruction && (!activeGroup || activeGroup.startOrdinal === 0)) {
            if (activeGroup) {
                activeGroup.lines.push(line);
                if (!partStarted && parentSection)
                    parentInstructions.push(line);
            }
            else {
                globalInstructions.push(line);
            }
            continue;
        }
        const standaloneHeading = line.length <= 100 &&
            PASSAGE_CONTEXT_TERMS.test(line) &&
            line === line.toLocaleUpperCase();
        if (standaloneHeading && (!activeGroup || activeGroup.startOrdinal === 0)) {
            if (activeGroup) {
                activeGroup.lines.push(line);
            }
            else {
                activeGroup = {
                    lines: [line],
                    startOrdinal: 0,
                    endOrdinal: 0,
                    questionRange: getRange(line),
                };
            }
            continue;
        }
        if (/^\d{1,3}[\.\)]\s+/.test(line)) {
            questionOrdinal += 1;
            if (activeGroup) {
                if (activeGroup.startOrdinal === 0) {
                    activeGroup.startOrdinal = questionOrdinal;
                }
                activeGroup.endOrdinal = questionOrdinal;
            }
        }
    }
    closeGroup();
    return questions.map((question, index) => {
        const ordinal = index + 1;
        const questionNumber = Number(question.num ?? ordinal);
        const group = groups.find((candidate) => candidate.questionRange
            ? questionNumber >= candidate.questionRange[0] &&
                questionNumber <= candidate.questionRange[1]
            : ordinal >= candidate.startOrdinal &&
                ordinal <= candidate.endOrdinal);
        const context = [
            ...globalInstructions,
            ...(group?.lines || []),
        ]
            .filter(Boolean)
            .join("\n");
        return context ? { ...question, sectionContext: context } : question;
    });
}
