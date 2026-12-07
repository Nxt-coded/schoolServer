"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.toggleExamVisibilityWithStrictMode = exports.selectCurrentPeriodAssessment = exports.resolveSubjectPeriodContext = exports.normalizePeriodValue = void 0;
const classroomModel_1 = __importDefault(require("../model/classroomModel"));
const schoolModel_1 = __importDefault(require("../model/schoolModel"));
const staffModel_1 = __importDefault(require("../model/staffModel"));
const subjectModel_1 = __importDefault(require("../model/subjectModel"));
const CLASS_SELECT = "presentTerm school schoolIDs teacherID schoolName className";
const SCHOOL_SELECT = "presentSession presentTerm schoolName classRooms classRM classes strictMode strictModeCode";
const normalizePeriodValue = (val) => (val || "")
    .trim()
    .toLowerCase()
    .replace(/\bfirst\b/g, "1st")
    .replace(/\bsecond\b/g, "2nd")
    .replace(/\bthird\b/g, "3rd")
    .replace(/\s+/g, " ");
exports.normalizePeriodValue = normalizePeriodValue;
const getRefId = (val) => {
    if (!val)
        return "";
    if (typeof val === "object" && val._id)
        return String(val._id);
    if (typeof val === "string")
        return val.trim();
    if (typeof val.toString === "function") {
        const str = val.toString();
        return str === "[object Object]" ? "" : str;
    }
    return "";
};
const resolveSchoolFromRefs = async (subject, classroom, subjectID) => {
    const directSchoolId = getRefId(classroom?.school) ||
        getRefId(classroom?.schoolIDs) ||
        getRefId(subject?.school) ||
        getRefId(subject?.schoolIDs);
    if (directSchoolId) {
        const found = await schoolModel_1.default
            .findById(directSchoolId)
            .select(SCHOOL_SELECT)
            .lean();
        if (found)
            return found;
    }
    // Prefer the subject's own teacher before classroom hints so stale or missing class links never cross schools
    const teacherIds = [
        getRefId(subject?.teacherID),
        getRefId(classroom?.teacherID),
    ].filter(Boolean);
    for (const tid of teacherIds) {
        const teacher = await staffModel_1.default
            .findById(tid)
            .select("schoolIDs school")
            .lean();
        const tSchoolId = getRefId(teacher?.schoolIDs) || getRefId(teacher?.school);
        if (tSchoolId) {
            const found = await schoolModel_1.default
                .findById(tSchoolId)
                .select(SCHOOL_SELECT)
                .lean();
            if (found)
                return found;
        }
    }
    const schoolName = subject?.schoolName || classroom?.schoolName;
    if (schoolName) {
        const found = await schoolModel_1.default
            .findOne({ schoolName })
            .select(SCHOOL_SELECT)
            .lean();
        if (found)
            return found;
    }
    const classOrConditions = classroom?._id
        ? [
            { classRooms: classroom._id },
            { classRM: classroom._id },
            { classes: classroom._id },
        ]
        : [];
    const subjectOrConditions = subjectID ? [{ subjects: subjectID }] : [];
    if (classOrConditions.length > 0 || subjectOrConditions.length > 0) {
        const found = await schoolModel_1.default
            .findOne({ $or: [...classOrConditions, ...subjectOrConditions] })
            .select(SCHOOL_SELECT)
            .lean();
        if (found)
            return found;
    }
    return null;
};
/**
 * Resolves the classroom, school, and normalized current term/session for a subject.
 * Prevents cross-school collisions when a subject's stored class reference is stale or deleted
 * by resolving the subject's school before falling back to className lookup.
 */
const resolveSubjectPeriodContext = async (subject, subjectID) => {
    const effectiveClassID = getRefId(subject?.subjectClassID) ||
        getRefId(subject?.subjectClassIDs) ||
        getRefId(subject?.classID) ||
        getRefId(subject?.classDetails);
    let classroom = null;
    if (effectiveClassID) {
        classroom = await classroomModel_1.default
            .findById(effectiveClassID)
            .select(CLASS_SELECT)
            .lean();
    }
    if (!classroom && subjectID) {
        classroom = await classroomModel_1.default
            .findOne({ classSubjects: subjectID })
            .select(CLASS_SELECT)
            .lean();
    }
    let school = await resolveSchoolFromRefs(subject, classroom, subjectID);
    if (!classroom && subject?.designated) {
        if (school) {
            const schoolClassIds = [
                ...(Array.isArray(school.classRooms) ? school.classRooms : []),
                ...(Array.isArray(school.classRM) ? school.classRM : []),
                ...(Array.isArray(school.classes) ? school.classes : []),
            ];
            const scopeConditions = [
                { school: school._id },
                { schoolIDs: String(school._id) },
            ];
            if (schoolClassIds.length > 0) {
                scopeConditions.push({ _id: { $in: schoolClassIds } });
            }
            if (school.schoolName) {
                scopeConditions.push({ schoolName: school.schoolName });
            }
            classroom = await classroomModel_1.default
                .findOne({
                className: subject.designated,
                $or: scopeConditions,
            })
                .select(CLASS_SELECT)
                .lean();
        }
        else if (subject?.schoolName) {
            classroom = await classroomModel_1.default
                .findOne({
                className: subject.designated,
                schoolName: subject.schoolName,
            })
                .select(CLASS_SELECT)
                .lean();
        }
        if (!classroom && !school) {
            classroom = await classroomModel_1.default
                .findOne({ className: subject.designated })
                .select(CLASS_SELECT)
                .lean();
        }
        if (classroom && !school) {
            school = await resolveSchoolFromRefs(subject, classroom, subjectID);
        }
    }
    const presentTerm = (0, exports.normalizePeriodValue)(classroom?.presentTerm || school?.presentTerm || "");
    const presentSession = (0, exports.normalizePeriodValue)(school?.presentSession || "");
    return { classroom, school, presentTerm, presentSession };
};
exports.resolveSubjectPeriodContext = resolveSubjectPeriodContext;
const selectCurrentPeriodAssessment = (items, status, presentTerm, presentSession, activeFlagField) => {
    const allItems = (items || []).filter((item) => item?.status === status);
    const matchesCurrentTerm = (item) => presentTerm
        ? (0, exports.normalizePeriodValue)(item?.term || "") === presentTerm
        : Boolean(item?.session);
    const matchesCurrentSession = (item) => presentSession
        ? !item?.session ||
            (0, exports.normalizePeriodValue)(item?.session || "") === presentSession
        : Boolean(item?.term);
    // Only return records belonging to the active term/session;
    // prefer exact session matches over legacy term-only uploads when both exist.
    const exactSessionMatches = allItems.filter((item) => matchesCurrentTerm(item) &&
        (!presentSession ||
            (0, exports.normalizePeriodValue)(item?.session || "") === presentSession));
    const currentPeriodMatches = exactSessionMatches.length > 0
        ? exactSessionMatches
        : allItems.filter((item) => matchesCurrentTerm(item) && matchesCurrentSession(item));
    if (activeFlagField) {
        const active = currentPeriodMatches.find((item) => item?.[activeFlagField] === true);
        if (active)
            return active;
    }
    return currentPeriodMatches[0];
};
exports.selectCurrentPeriodAssessment = selectCurrentPeriodAssessment;
/**
 * Verifies the school's Strict Mode 4-digit special code (when Strict Mode is active)
 * before toggling whether an examination is visible (`startExam`) to students.
 */
const toggleExamVisibilityWithStrictMode = async ({ examID, started, strictModeCode, model, }) => {
    const existingExam = await model.findById(examID);
    if (!existingExam) {
        return {
            status: 404,
            body: {
                message: "Examination not found",
                status: 404,
            },
        };
    }
    const subjectRef = getRefId(existingExam?.subject) || getRefId(existingExam?.subjectID);
    let subject = subjectRef
        ? await subjectModel_1.default.findById(subjectRef).lean()
        : null;
    if (!subject) {
        subject = await subjectModel_1.default
            .findOne({ examination: existingExam._id })
            .lean();
    }
    const { school } = await (0, exports.resolveSubjectPeriodContext)(subject, subject?._id ? String(subject._id) : subjectRef || undefined);
    if (school?.strictMode) {
        const providedCode = String(strictModeCode ?? "").trim();
        const expectedCode = String(school?.strictModeCode ?? "").trim();
        if (!providedCode) {
            return {
                status: 403,
                body: {
                    message: "Strict Mode is enabled. Please enter the 4-digit admin special code to change examination visibility.",
                    requiresStrictCode: true,
                    status: 403,
                },
            };
        }
        if (!expectedCode || providedCode !== expectedCode) {
            return {
                status: 403,
                body: {
                    message: "Invalid 4-digit admin special code.",
                    requiresStrictCode: true,
                    status: 403,
                },
            };
        }
    }
    const updated = await model.findByIdAndUpdate(examID, { startExam: started }, { new: true });
    return {
        status: 201,
        body: {
            message: "start subject exam read successfully",
            data: updated,
            status: 201,
        },
    };
};
exports.toggleExamVisibilityWithStrictMode = toggleExamVisibilityWithStrictMode;
