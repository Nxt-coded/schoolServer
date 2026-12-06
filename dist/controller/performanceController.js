"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.deleteSelectedStudentsFromQuiz = exports.deleteAllPerformancesForQuiz = exports.deletePerformance = exports.readOneSubjectMidTestResultPreformance = exports.readMidTestResult = exports.readStudentMidTestResult = exports.readOneSubjectMidTestResult = exports.readExamResult = exports.readStudentExamResult = exports.readOneSubjectExamResult = exports.readSubjectExamResult = exports.readSubjectMidTestResult = exports.createMidTestPerformance = exports.createExamPerformance = exports.readQuizResult = exports.readStudentQuizResult = exports.readOneSubjectQuizResult = exports.updateQuitSubjectQuizResultRecorded = exports.updateSubjectQuizResultRecorded = exports.readSubjectQuizResult = exports.createQuizPerformance = void 0;
const mongoose_1 = require("mongoose");
const studentModel_1 = __importDefault(require("../model/studentModel"));
const quizModel_1 = __importDefault(require("../model/quizModel"));
const subjectModel_1 = __importDefault(require("../model/subjectModel"));
const performanceModel_1 = __importDefault(require("../model/performanceModel"));
const examinationModel_1 = __importDefault(require("../model/examinationModel"));
const midTestModel_1 = __importDefault(require("../model/midTestModel"));
const parseFiniteNumber = (val) => {
    if (val === undefined || val === null || val === "")
        return undefined;
    const num = Number(val);
    return Number.isFinite(num) ? num : undefined;
};
const normalizeSubmissionMetrics = (body, quizData, maxQuestionCount) => {
    const rawAttempted = parseFiniteNumber(body?.questionsAttempted);
    const questionsAttempted = rawAttempted !== undefined
        ? Math.max(0, maxQuestionCount > 0
            ? Math.min(maxQuestionCount, Math.round(rawAttempted))
            : Math.round(rawAttempted))
        : undefined;
    const durationHours = parseFloat(String(quizData?.quiz?.instruction?.duration || ""));
    const instructionDurationSeconds = Number.isFinite(durationHours) && durationHours > 0
        ? Math.round(durationHours * 3600)
        : undefined;
    const rawTotalDuration = parseFiniteNumber(body?.totalDurationSeconds);
    const totalDurationSeconds = rawTotalDuration !== undefined && rawTotalDuration > 0
        ? Math.round(rawTotalDuration)
        : instructionDurationSeconds;
    const rawTimeTaken = parseFiniteNumber(body?.timeTakenSeconds);
    const timeTakenSeconds = rawTimeTaken !== undefined
        ? Math.max(0, totalDurationSeconds
            ? Math.min(totalDurationSeconds, Math.round(rawTimeTaken))
            : Math.round(rawTimeTaken))
        : undefined;
    return {
        ...(questionsAttempted !== undefined ? { questionsAttempted } : {}),
        ...(timeTakenSeconds !== undefined ? { timeTakenSeconds } : {}),
        ...(totalDurationSeconds !== undefined ? { totalDurationSeconds } : {}),
    };
};
const createQuizPerformance = async (req, res) => {
    try {
        const { studentID, quizID, subjectID } = req.params;
        const { studentScore, studentGrade, remark, totalQuestions, markPerQuestion, status, } = req.body;
        if (!studentID || !quizID || !subjectID) {
            return res.status(400).json({
                message: "studentID, quizID and subjectID are required",
                status: 400,
            });
        }
        const studentInfo = await studentModel_1.default.findById(studentID);
        if (!studentInfo) {
            return res
                .status(404)
                .json({ message: "Student not found", status: 404 });
        }
        const quizData = await quizModel_1.default.findById(quizID);
        if (!quizData) {
            return res.status(404).json({ message: "Exam not found", status: 404 });
        }
        const subject = await subjectModel_1.default.findById(subjectID);
        if (!subject) {
            return res
                .status(404)
                .json({ message: "Subject not found", status: 404 });
        }
        // compute performanceRating safely
        const questionCount = Array.isArray(quizData?.quiz?.question)
            ? quizData.quiz.question.length
            : typeof quizData?.quiz === "number"
                ? quizData.quiz
                : 0;
        const perfRating = questionCount > 0 && typeof studentScore === "number"
            ? Number(((studentScore / questionCount) * 100).toFixed(2))
            : 0;
        // count existing attempts for this student and this quiz
        const existingAttempts = await performanceModel_1.default.countDocuments({
            student: studentID,
            quizID,
        });
        const attemptNumber = existingAttempts + 1;
        // create performance document
        const quizQuestionMax = questionCount || Number(totalQuestions) || 0;
        const quizMetrics = normalizeSubmissionMetrics(req.body, quizData, quizQuestionMax);
        const performanceDoc = await performanceModel_1.default.create({
            remark,
            subjectTitle: quizData?.subjectTitle,
            studentScore,
            studentGrade,
            totalQuestions,
            markPerQuestion,
            ...quizMetrics,
            quizDone: true,
            status,
            performanceRating: perfRating,
            attemptNumber,
            className: studentInfo?.classAssigned,
            quizID: quizID,
            studentName: `${studentInfo?.studentFirstName || ""} ${studentInfo?.studentLastName || ""}`.trim(),
            studentAvatar: studentInfo?.avatar,
            subjectID: subject._id,
            student: studentID,
        });
        // push performance id to examination, student and subject safely
        const perfId = new mongoose_1.Types.ObjectId(performanceDoc._id);
        const ensureAndPush = async (Model, id) => {
            const doc = await Model.findById(id).select("performance");
            if (!doc)
                return;
            if (!Array.isArray(doc.performance)) {
                // initialize to empty array if null or not an array
                doc.performance = [];
            }
            doc.performance.push(perfId);
            await doc.save();
        };
        await Promise.all([
            ensureAndPush(examinationModel_1.default, quizID),
            ensureAndPush(studentModel_1.default, studentID),
            ensureAndPush(subjectModel_1.default, subjectID),
        ]);
        // Recalculate student's totalPerformance from performanceModel (source of truth)
        const performances = await performanceModel_1.default
            .find({ student: studentID })
            .select("performanceRating")
            .lean();
        const ratings = (performances || [])
            .map((p) => typeof p.performanceRating === "number" && !isNaN(p.performanceRating)
            ? p.performanceRating
            : null)
            .filter((r) => r !== null);
        const totalSum = ratings.reduce((a, b) => a + b, 0);
        const count = ratings.length;
        const avg = count > 0 ? totalSum / count : 0;
        await studentModel_1.default.findByIdAndUpdate(studentID, { totalPerformance: avg });
        return res.status(201).json({
            message: "exam performance created successfully",
            data: performanceDoc,
            status: 201,
        });
    }
    catch (error) {
        return res.status(500).json({
            message: "Error creating exam performance",
            status: 500,
            data: error?.message,
        });
    }
};
exports.createQuizPerformance = createQuizPerformance;
const readSubjectQuizResult = async (req, res) => {
    try {
        const { subjectID } = req.params;
        const subject = await subjectModel_1.default.findById(subjectID).populate({
            path: "performance",
            options: {
                sort: {
                    time: 1,
                },
            },
        });
        return res.status(201).json({
            message: "subject quiz performance read successfully",
            data: subject,
            status: 201,
        });
    }
    catch (error) {
        return res.status(404).json({
            message: "Error creating subject quiz",
            status: 404,
        });
    }
};
exports.readSubjectQuizResult = readSubjectQuizResult;
const updateSubjectQuizResultRecorded = async (req, res) => {
    try {
        const { performanceID } = req.params;
        const subject = await performanceModel_1.default.findByIdAndUpdate(performanceID, {
            quizRecorded: true,
        }, { new: true });
        return res.status(201).json({
            message: "subject quiz performance recorded successfully",
            data: subject,
            status: 201,
        });
    }
    catch (error) {
        return res.status(404).json({
            message: "Error creating subject quiz",
            status: 404,
        });
    }
};
exports.updateSubjectQuizResultRecorded = updateSubjectQuizResultRecorded;
const updateQuitSubjectQuizResultRecorded = async (req, res) => {
    try {
        const { performanceID } = req.params;
        const subject = await performanceModel_1.default.findByIdAndUpdate(performanceID, {
            quizRecorded: false,
        }, { new: true });
        return res.status(201).json({
            message: "subject quiz performance recorded successfully",
            data: subject,
            status: 201,
        });
    }
    catch (error) {
        return res.status(404).json({
            message: "Error creating subject quiz",
            status: 404,
        });
    }
};
exports.updateQuitSubjectQuizResultRecorded = updateQuitSubjectQuizResultRecorded;
const readOneSubjectQuizResult = async (req, res) => {
    try {
        const { subjectID, quizID } = req.params;
        const quiz = await quizModel_1.default.findById(quizID);
        const subject = await subjectModel_1.default.findById(subjectID).populate({
            path: "performance",
            options: { sort: { time: 1 } },
        });
        if (!quiz || !subject) {
            return res.status(404).json({
                message: "Subject or Quiz not found",
                status: 404,
            });
        }
        const idCompare = subject?.quiz?.some((id) => id.toString() === quiz._id.toString());
        if (idCompare) {
            const filteredPerformance = subject?.performance?.filter((el) => el.quizID.toString() === quiz._id.toString());
            return res.status(201).json({
                message: "Filtered quiz performance read successfully",
                data: filteredPerformance,
                status: 201,
            });
        }
        else {
            return res.status(404).json({
                message: "QuizID and Subject Quiz don't align",
                status: 404,
            });
        }
    }
    catch (error) {
        return res.status(500).json({
            message: "Error reading subject quiz performance",
            status: 500,
        });
    }
};
exports.readOneSubjectQuizResult = readOneSubjectQuizResult;
const readStudentQuizResult = async (req, res) => {
    try {
        const { studentID } = req.params;
        const subject = await studentModel_1.default.findById(studentID).populate({
            path: "performance",
            options: {
                sort: {
                    createdAt: -1,
                },
            },
        });
        return res.status(201).json({
            message: "subject quiz performance read successfully",
            data: subject,
            status: 201,
        });
    }
    catch (error) {
        return res.status(404).json({
            message: "Error creating subject quiz",
            status: 404,
        });
    }
};
exports.readStudentQuizResult = readStudentQuizResult;
const readQuizResult = async (req, res) => {
    try {
        const { quizID } = req.params;
        const subject = await quizModel_1.default.findById(quizID).populate({
            path: "performance",
            options: {
                sort: {
                    time: 1,
                },
            },
        });
        return res.status(201).json({
            message: "subject quiz performance read successfully",
            data: subject,
            status: 201,
        });
    }
    catch (error) {
        return res.status(404).json({
            message: "Error creating subject quiz",
            status: 404,
        });
    }
};
exports.readQuizResult = readQuizResult;
// Examination
const createExamPerformance = async (req, res) => {
    try {
        const { studentID, quizID, subjectID } = req.params;
        const { studentScore, studentGrade, remark, totalQuestions, markPerQuestion, status, } = req.body;
        if (!studentID || !quizID || !subjectID) {
            return res.status(400).json({
                message: "studentID, quizID and subjectID are required",
                status: 400,
            });
        }
        const studentInfo = await studentModel_1.default.findById(studentID);
        if (!studentInfo) {
            return res.status(404).json({ message: "Student not found", status: 404 });
        }
        const quizData = await examinationModel_1.default.findById(quizID);
        if (!quizData) {
            return res.status(404).json({ message: "Examination not found", status: 404 });
        }
        const roundID = String(req.body.roundID || quizData.currentRound || 1);
        if (roundID !== String(quizData.currentRound || 1)) {
            return res.status(409).json({
                message: "This examination round is no longer active",
                status: 409,
            });
        }
        const now = Date.now();
        const SUBMISSION_GRACE_MS = 5 * 60 * 1000; // Allow in-flight auto-submits near deadline
        const closesAtMs = quizData.closesAt ? new Date(quizData.closesAt).getTime() : null;
        const opensAtMs = quizData.opensAt ? new Date(quizData.opensAt).getTime() : null;
        const pastOpenWindow = opensAtMs !== null && now < opensAtMs;
        const pastGraceClose = closesAtMs !== null && now > closesAtMs + SUBMISSION_GRACE_MS;
        if (!quizData.startExam || pastOpenWindow || pastGraceClose) {
            return res.status(403).json({
                message: "This examination is not currently available",
                status: 403,
            });
        }
        const subject = await subjectModel_1.default.findById(subjectID);
        if (!subject) {
            return res.status(404).json({ message: "Subject not found", status: 404 });
        }
        const roundFilter = roundID === "1"
            ? {
                $or: [
                    { roundID },
                    { roundID: { $exists: false } },
                    { roundID: null },
                ],
            }
            : { roundID };
        const duplicateAttempt = await performanceModel_1.default.findOne({
            student: studentID,
            quizID,
            ...roundFilter,
        });
        if (duplicateAttempt) {
            return res.status(409).json({
                message: "You have already submitted this examination round",
                status: 409,
            });
        }
        const existingAttempts = await performanceModel_1.default.countDocuments({
            student: studentID,
            quizID,
        });
        const attemptNumber = existingAttempts + 1;
        const questionCount = Array.isArray(quizData?.quiz?.question) && quizData.quiz.question.length > 0
            ? quizData.quiz.question.length
            : Number(totalQuestions) || 1;
        const rawScore = Number(studentScore);
        const boundedScore = Number.isFinite(rawScore)
            ? Math.max(0, Math.min(questionCount, rawScore))
            : 0;
        const performanceRating = Number(((boundedScore / questionCount) * 100).toFixed(2));
        const examMetrics = normalizeSubmissionMetrics(req.body, quizData, questionCount);
        const quizes = await performanceModel_1.default.create({
            remark,
            subjectTitle: quizData?.subjectTitle,
            studentScore: boundedScore,
            studentGrade,
            totalQuestions,
            markPerQuestion,
            ...examMetrics,
            quizDone: true,
            status,
            performanceRating,
            attemptNumber,
            roundID,
            className: studentInfo?.classAssigned,
            quizID: quizID,
            studentName: `${studentInfo?.studentFirstName || ""} ${studentInfo?.studentLastName || ""}`.trim(),
            studentAvatar: studentInfo?.avatar,
            subjectID: subject._id,
            student: studentID,
        });
        const perfId = new mongoose_1.Types.ObjectId(quizes._id);
        const ensureAndPush = async (Model, id) => {
            const doc = await Model.findById(id).select("performance");
            if (!doc)
                return;
            if (!Array.isArray(doc.performance)) {
                doc.performance = [];
            }
            doc.performance.push(perfId);
            await doc.save();
        };
        await Promise.all([
            ensureAndPush(examinationModel_1.default, quizID),
            ensureAndPush(studentModel_1.default, studentID),
            ensureAndPush(subjectModel_1.default, subjectID),
        ]);
        // Recalculate student's totalPerformance
        const performances = await performanceModel_1.default
            .find({ student: studentID })
            .select("performanceRating")
            .lean();
        const ratings = (performances || [])
            .map((p) => typeof p.performanceRating === "number" && !isNaN(p.performanceRating)
            ? p.performanceRating
            : null)
            .filter((r) => r !== null);
        const totalSum = ratings.reduce((a, b) => a + b, 0);
        const avg = ratings.length > 0 ? totalSum / ratings.length : 0;
        await studentModel_1.default.findByIdAndUpdate(studentID, { totalPerformance: avg });
        return res.status(201).json({
            message: "quiz entry created successfully",
            data: quizes,
            status: 201,
        });
    }
    catch (error) {
        return res.status(500).json({
            message: "Error creating class subject quiz",
            status: 500,
            data: error.message,
        });
    }
};
exports.createExamPerformance = createExamPerformance;
// Mid Test
// export const createMidTestPerformance = async (
//   req: Request,
//   res: Response
// ): Promise<Response> => {
//   try {
//     const { studentID, quizID, subjectID } = req.params;
//     const {
//       studentScore,
//       studentGrade,
//       remark,
//       totalQuestions,
//       markPerQuestion,
//       status,
//     } = req.body;
//     const studentInfo: any = await studentModel
//       .findById(studentID)
//       .populate({ path: "performance" });
//     const quizData: any = await midTestModel.findById(quizID);
//     const subject = await subjectModel.findById(subjectID);
//     if (quizData) {
//       const existingAttempts = await performanceModel.countDocuments({
//         student: studentID,
//         quizID,
//       });
//       const attemptNumber = existingAttempts + 1;
//       const quizes = await performanceModel.create({
//         remark,
//         subjectTitle: quizData?.subjectTitle,
//         studentScore,
//         studentGrade,
//         totalQuestions,
//         markPerQuestion,
//         quizDone: true,
//         status,
//         performanceRating: parseInt(
//           ((studentScore / quizData?.quiz?.question.length) * 100).toFixed(2)
//         ),
//         attemptNumber,
//         className: studentInfo?.classAssigned,
//         quizID: quizID,
//         studentID,
//         studentName: `${studentInfo?.studentFirstName} ${studentInfo?.studentLastName}`,
//         studentAvatar: studentInfo.avatar,
//         subjectID: subject?._id,
//         student: studentID,
//       });
//       quizData?.performance?.push(new Types.ObjectId(quizes._id));
//       await quizData?.save();
//       // studentInfo?.performance?.push(new Types.ObjectId(quizes._id));
//       // await studentInfo?.save();
//       await studentModel.findByIdAndUpdate(
//         studentID,
//         { $push: { performance: new Types.ObjectId(quizes._id) } },
//         { new: true }
//       );
//       subject?.performance?.push(new Types.ObjectId(quizes._id));
//       await subject?.save();
//       // Recalculate student's totalPerformance using only valid numeric ratings
//       const getStudent = await studentModel.findById(studentID).populate({
//         path: "performance",
//       });
//       const ratings: number[] = [];
//       getStudent?.performance?.forEach((el: any) => {
//         if (
//           typeof el.performanceRating === "number" &&
//           !isNaN(el.performanceRating)
//         ) {
//           ratings.push(el.performanceRating);
//         }
//       });
//       const totalSum = ratings.reduce((a: number, b: number) => a + b, 0);
//       const count = ratings.length;
//       const avg = count > 0 ? totalSum / count : 0;
//       await studentModel.findByIdAndUpdate(
//         studentID,
//         { totalPerformance: avg },
//         { new: true }
//       );
//       return res.status(201).json({
//         message: "quiz entry created successfully",
//         data: quizes,
//         status: 201,
//       });
//     } else {
//       return res.status(404).json({
//         message: "Subject doesn't exist for this class",
//         status: 404,
//       });
//     }
//   } catch (error: any) {
//     return res.status(404).json({
//       message: "Error creating class subject quiz",
//       status: 404,
//       data: error.message,
//     });
//   }
// };
const createMidTestPerformance = async (req, res) => {
    try {
        const { studentID, quizID, subjectID } = req.params;
        const { studentScore, studentGrade, remark, totalQuestions, markPerQuestion, status, } = req.body;
        if (!studentID || !quizID || !subjectID) {
            return res.status(400).json({
                message: "studentID, quizID and subjectID are required",
                status: 400,
            });
        }
        const studentInfo = await studentModel_1.default.findById(studentID);
        if (!studentInfo) {
            return res.status(404).json({ message: "Student not found", status: 404 });
        }
        const quizData = await midTestModel_1.default.findById(quizID);
        if (!quizData) {
            return res.status(404).json({ message: "Mid test not found", status: 404 });
        }
        const roundID = String(req.body.roundID || quizData.currentRound || 1);
        if (roundID !== String(quizData.currentRound || 1)) {
            return res.status(409).json({
                message: "This mid-test round is no longer active",
                status: 409,
            });
        }
        const now = Date.now();
        if (!quizData.startMidTest ||
            (quizData.opensAt && now < new Date(quizData.opensAt).getTime()) ||
            (quizData.closesAt && now > new Date(quizData.closesAt).getTime())) {
            return res.status(403).json({
                message: "This mid-test is not currently available",
                status: 403,
            });
        }
        const subject = await subjectModel_1.default.findById(subjectID);
        if (!subject) {
            return res.status(404).json({ message: "Subject not found", status: 404 });
        }
        const existingPerformance = await performanceModel_1.default.findOne({
            student: studentID,
            quizID,
            subjectID,
            ...(roundID === "1"
                ? {
                    $or: [
                        { roundID },
                        { roundID: { $exists: false } },
                        { roundID: null },
                    ],
                }
                : { roundID }),
        });
        if (existingPerformance) {
            return res.status(409).json({
                message: "You have already submitted this mid-test round",
                status: 409,
            });
        }
        const existingAttempts = await performanceModel_1.default.countDocuments({
            student: studentID,
            quizID,
        });
        const attemptNumber = existingAttempts + 1;
        const questionCount = quizData?.quiz?.question?.length || 1;
        const performanceRating = Number(((studentScore / questionCount) * 100).toFixed(2));
        const midTestMetrics = normalizeSubmissionMetrics(req.body, quizData, questionCount || Number(totalQuestions) || 0);
        const quizes = await performanceModel_1.default.create({
            remark,
            subjectTitle: quizData?.subjectTitle,
            studentScore,
            studentGrade,
            totalQuestions,
            markPerQuestion,
            ...midTestMetrics,
            quizDone: true,
            status,
            performanceRating,
            attemptNumber,
            roundID,
            className: studentInfo?.classAssigned,
            quizID: quizID,
            studentName: `${studentInfo?.studentFirstName || ""} ${studentInfo?.studentLastName || ""}`.trim(),
            studentAvatar: studentInfo?.avatar,
            subjectID: subject._id,
            student: studentID,
        });
        const perfId = new mongoose_1.Types.ObjectId(quizes._id);
        const ensureAndPush = async (Model, id) => {
            const doc = await Model.findById(id).select("performance");
            if (!doc)
                return;
            if (!Array.isArray(doc.performance)) {
                doc.performance = [];
            }
            doc.performance.push(perfId);
            await doc.save();
        };
        await Promise.all([
            ensureAndPush(midTestModel_1.default, quizID),
            ensureAndPush(studentModel_1.default, studentID),
            ensureAndPush(subjectModel_1.default, subjectID),
        ]);
        // Recalculate student's totalPerformance
        const performances = await performanceModel_1.default
            .find({ student: studentID })
            .select("performanceRating")
            .lean();
        const ratings = (performances || [])
            .map((p) => typeof p.performanceRating === "number" && !isNaN(p.performanceRating)
            ? p.performanceRating
            : null)
            .filter((r) => r !== null);
        const totalSum = ratings.reduce((a, b) => a + b, 0);
        const avg = ratings.length > 0 ? totalSum / ratings.length : 0;
        await studentModel_1.default.findByIdAndUpdate(studentID, { totalPerformance: avg });
        return res.status(201).json({
            message: "Mid test performance created successfully",
            data: quizes,
            status: 201,
        });
    }
    catch (error) {
        return res.status(500).json({
            message: "Error creating mid test performance",
            status: 500,
            data: error.message,
        });
    }
};
exports.createMidTestPerformance = createMidTestPerformance;
const readSubjectMidTestResult = async (req, res) => {
    try {
        const { subjectID } = req.params;
        const subject = await subjectModel_1.default.findById(subjectID).populate({
            path: "performance",
            options: {
                sort: {
                    time: 1,
                },
            },
        });
        return res.status(201).json({
            message: "subject quiz performance read successfully",
            data: subject,
            status: 201,
        });
    }
    catch (error) {
        return res.status(404).json({
            message: "Error creating subject quiz",
            status: 404,
        });
    }
};
exports.readSubjectMidTestResult = readSubjectMidTestResult;
const readSubjectExamResult = async (req, res) => {
    try {
        const { subjectID } = req.params;
        const subject = await subjectModel_1.default.findById(subjectID).populate({
            path: "performance",
            options: {
                sort: {
                    time: 1,
                },
            },
        });
        return res.status(201).json({
            message: "subject quiz performance read successfully",
            data: subject,
            status: 201,
        });
    }
    catch (error) {
        return res.status(404).json({
            message: "Error creating subject quiz",
            status: 404,
        });
    }
};
exports.readSubjectExamResult = readSubjectExamResult;
const readOneSubjectExamResult = async (req, res) => {
    try {
        const { subjectID, quizID } = req.params;
        const quiz = await examinationModel_1.default.findById(quizID);
        const subject = await subjectModel_1.default.findById(subjectID).populate({
            path: "performance",
            options: { sort: { time: 1 } },
        });
        if (!quiz || !subject) {
            return res.status(404).json({
                message: "Subject or Quiz not found",
                status: 404,
            });
        }
        const idCompare = subject?.examination?.some((id) => id.toString() === quiz._id.toString());
        if (idCompare) {
            const filteredPerformance = subject?.performance?.filter((el) => el.quizID.toString() === quiz._id.toString());
            return res.status(201).json({
                message: "Filtered quiz performance read successfully",
                data: filteredPerformance,
                status: 201,
            });
        }
        else {
            return res.status(404).json({
                message: "QuizID and Subject Quiz don't align",
                status: 404,
            });
        }
    }
    catch (error) {
        return res.status(500).json({
            message: "Error reading subject quiz performance",
            status: 500,
        });
    }
};
exports.readOneSubjectExamResult = readOneSubjectExamResult;
const readStudentExamResult = async (req, res) => {
    try {
        const { studentID } = req.params;
        const subject = await studentModel_1.default.findById(studentID).populate({
            path: "performance",
            options: {
                sort: {
                    createdAt: -1,
                },
            },
        });
        return res.status(201).json({
            message: "subject quiz performance read successfully",
            data: subject,
            status: 201,
        });
    }
    catch (error) {
        return res.status(404).json({
            message: "Error creating subject quiz",
            status: 404,
        });
    }
};
exports.readStudentExamResult = readStudentExamResult;
const readExamResult = async (req, res) => {
    try {
        const { quizID } = req.params;
        const subject = await examinationModel_1.default.findById(quizID).populate({
            path: "performance",
            options: {
                sort: {
                    time: 1,
                },
            },
        });
        return res.status(201).json({
            message: "subject quiz performance read successfully",
            data: subject,
            status: 201,
        });
    }
    catch (error) {
        return res.status(404).json({
            message: "Error creating subject quiz",
            status: 404,
        });
    }
};
exports.readExamResult = readExamResult;
const readOneSubjectMidTestResult = async (req, res) => {
    try {
        const { subjectID, quizID } = req.params;
        const quiz = await midTestModel_1.default.findById(quizID);
        const subject = await subjectModel_1.default.findById(subjectID).populate({
            path: "performance",
            options: { sort: { time: 1 } },
        });
        if (!quiz || !subject) {
            return res.status(404).json({
                message: "Subject or Quiz not found",
                status: 404,
            });
        }
        const idCompare = subject?.examination?.some((id) => id.toString() === quiz._id.toString());
        if (idCompare) {
            const filteredPerformance = subject?.performance?.filter((el) => el.quizID.toString() === quiz._id.toString());
            return res.status(201).json({
                message: "Filtered quiz performance read successfully",
                data: filteredPerformance,
                status: 201,
            });
        }
        else {
            return res.status(404).json({
                message: "QuizID and Subject Quiz don't align",
                status: 404,
            });
        }
    }
    catch (error) {
        return res.status(500).json({
            message: "Error reading subject quiz performance",
            status: 500,
        });
    }
};
exports.readOneSubjectMidTestResult = readOneSubjectMidTestResult;
const readStudentMidTestResult = async (req, res) => {
    try {
        const { studentID } = req.params;
        const subject = await studentModel_1.default.findById(studentID).populate({
            path: "performance",
            options: {
                sort: {
                    createdAt: -1,
                },
            },
        });
        const x = subject?.performance?.filter((el) => el.status === "midTest");
        return res.status(201).json({
            message: "subject quiz performance read successfully",
            data: x,
            status: 201,
        });
    }
    catch (error) {
        return res.status(404).json({
            message: "Error creating subject quiz",
            status: 404,
        });
    }
};
exports.readStudentMidTestResult = readStudentMidTestResult;
const readMidTestResult = async (req, res) => {
    try {
        const { quizID } = req.params;
        const subject = await midTestModel_1.default.findById(quizID).populate({
            path: "performance",
            options: {
                sort: {
                    time: 1,
                },
            },
        });
        return res.status(201).json({
            message: "subject quiz performance read successfully",
            data: subject,
            status: 201,
        });
    }
    catch (error) {
        return res.status(404).json({
            message: "Error creating subject quiz",
            status: 404,
        });
    }
};
exports.readMidTestResult = readMidTestResult;
const readOneSubjectMidTestResultPreformance = async (req, res) => {
    try {
        const { subjectID, quizID } = req.params;
        const quiz = await midTestModel_1.default.findById(quizID);
        const subject = await subjectModel_1.default.findById(subjectID).populate({
            path: "performance",
            options: { sort: { time: 1 } },
        });
        if (!quiz || !subject) {
            return res.status(404).json({
                message: "Subject or Quiz not found",
                status: 404,
            });
        }
        const idCompare = subject?.examination?.some((id) => id.toString() === quiz._id.toString());
        if (idCompare) {
            const filteredPerformance = subject?.performance?.filter((el) => el.quizID.toString() === quiz._id.toString());
            return res.status(201).json({
                message: "Filtered quiz performance read successfully",
                data: filteredPerformance,
                status: 201,
            });
        }
        else {
            return res.status(404).json({
                message: "QuizID and Subject Quiz don't align",
                status: 404,
            });
        }
    }
    catch (error) {
        return res.status(500).json({
            message: "Error reading subject quiz performance",
            status: 500,
        });
    }
};
exports.readOneSubjectMidTestResultPreformance = readOneSubjectMidTestResultPreformance;
const deletePerformance = async (req, res) => {
    try {
        const { performanceID } = req.params;
        if (!performanceID) {
            return res
                .status(400)
                .json({ message: "performanceID is required", status: 400 });
        }
        const perf = await performanceModel_1.default.findById(performanceID);
        if (!perf) {
            return res
                .status(404)
                .json({ message: "Performance not found", status: 404 });
        }
        const studentID = perf.student;
        const quizID = perf.quizID;
        // Delete the performance document
        await performanceModel_1.default.findByIdAndDelete(performanceID);
        // Remove references from possible quiz/exam/midTest entries
        await quizModel_1.default.updateMany({ performance: performanceID }, { $pull: { performance: performanceID } });
        await examinationModel_1.default.updateMany({ performance: performanceID }, { $pull: { performance: performanceID } });
        await midTestModel_1.default.updateMany({ performance: performanceID }, { $pull: { performance: performanceID } });
        // Remove from subject and student
        await subjectModel_1.default.updateMany({ performance: performanceID }, { $pull: { performance: performanceID } });
        await studentModel_1.default.updateMany({ performance: performanceID }, { $pull: { performance: performanceID } });
        // Recalculate student's totalPerformance
        if (studentID) {
            const student = await studentModel_1.default
                .findById(studentID)
                .populate({ path: "performance" });
            if (student) {
                const ratings = [];
                student.performance?.forEach((el) => {
                    if (typeof el.performanceRating === "number" &&
                        !isNaN(el.performanceRating)) {
                        ratings.push(el.performanceRating);
                    }
                });
                const totalSum = ratings.reduce((a, b) => a + b, 0);
                const count = ratings.length;
                const avg = count > 0 ? totalSum / count : 0;
                await studentModel_1.default.findByIdAndUpdate(studentID, { totalPerformance: avg }, { new: true });
            }
        }
        return res
            .status(200)
            .json({ message: "Performance deleted successfully", status: 200 });
    }
    catch (error) {
        return res
            .status(500)
            .json({
            message: "Error deleting performance",
            data: error.message,
            status: 500,
        });
    }
};
exports.deletePerformance = deletePerformance;
const deleteAllPerformancesForQuiz = async (req, res) => {
    try {
        const { quizID } = req.params;
        if (!quizID) {
            return res
                .status(400)
                .json({ message: "quizID is required", status: 400 });
        }
        // Find all performances for this quizID
        const performances = await performanceModel_1.default.find({ quizID }).lean();
        if (!performances || performances.length === 0) {
            return res
                .status(404)
                .json({ message: "No performances found for this quiz", status: 404 });
        }
        const perfIds = performances.map((p) => p._id);
        const studentIds = Array.from(new Set(performances.map((p) => String(p.student)).filter(Boolean)));
        // Remove references from quizzes, examinations, midTests, subjects and students
        await Promise.all([
            quizModel_1.default.updateMany({ performance: { $in: perfIds } }, { $pull: { performance: { $in: perfIds } } }),
            examinationModel_1.default.updateMany({ performance: { $in: perfIds } }, { $pull: { performance: { $in: perfIds } } }),
            midTestModel_1.default.updateMany({ performance: { $in: perfIds } }, { $pull: { performance: { $in: perfIds } } }),
            subjectModel_1.default.updateMany({ performance: { $in: perfIds } }, { $pull: { performance: { $in: perfIds } } }),
            studentModel_1.default.updateMany({ performance: { $in: perfIds } }, { $pull: { performance: { $in: perfIds } } }),
        ]);
        // Delete the performance documents themselves
        await performanceModel_1.default.deleteMany({ _id: { $in: perfIds } });
        // Recalculate totalPerformance for affected students
        await Promise.all(studentIds.map(async (sid) => {
            if (!sid)
                return;
            const remaining = await performanceModel_1.default
                .find({ student: sid })
                .select("performanceRating")
                .lean();
            const ratings = (remaining || [])
                .map((p) => typeof p.performanceRating === "number" &&
                !isNaN(p.performanceRating)
                ? p.performanceRating
                : null)
                .filter((r) => r !== null);
            const avg = ratings.length > 0
                ? ratings.reduce((a, b) => a + b, 0) / ratings.length
                : 0;
            await studentModel_1.default.findByIdAndUpdate(sid, { totalPerformance: avg }, { new: true });
        }));
        return res.status(200).json({
            message: "All performances for quiz deleted successfully",
            status: 200,
        });
    }
    catch (error) {
        return res.status(500).json({
            message: "Error deleting performances for quiz",
            data: error?.message,
            status: 500,
        });
    }
};
exports.deleteAllPerformancesForQuiz = deleteAllPerformancesForQuiz;
const deleteSelectedStudentsFromQuiz = async (req, res) => {
    try {
        const { quizID } = req.params;
        const { studentIDs } = req.body; // expect array of student IDs
        if (!quizID) {
            return res
                .status(400)
                .json({ message: "quizID is required", status: 400 });
        }
        if (!Array.isArray(studentIDs) || studentIDs.length === 0) {
            return res
                .status(400)
                .json({ message: "studentIDs (array) is required", status: 400 });
        }
        // Find performances for this quiz and the selected students
        const performances = await performanceModel_1.default
            .find({ quizID, student: { $in: studentIDs } })
            .lean();
        if (!performances || performances.length === 0) {
            return res
                .status(404)
                .json({
                message: "No matching performances found for given students and quiz",
                status: 404,
            });
        }
        const perfIds = performances.map((p) => p._id);
        const affectedStudents = Array.from(new Set(performances.map((p) => String(p.student)).filter(Boolean)));
        // Remove references from quiz/exam/midTest/subject/student documents
        await Promise.all([
            quizModel_1.default.updateMany({ performance: { $in: perfIds } }, { $pull: { performance: { $in: perfIds } } }),
            examinationModel_1.default.updateMany({ performance: { $in: perfIds } }, { $pull: { performance: { $in: perfIds } } }),
            midTestModel_1.default.updateMany({ performance: { $in: perfIds } }, { $pull: { performance: { $in: perfIds } } }),
            subjectModel_1.default.updateMany({ performance: { $in: perfIds } }, { $pull: { performance: { $in: perfIds } } }),
            studentModel_1.default.updateMany({ performance: { $in: perfIds } }, { $pull: { performance: { $in: perfIds } } }),
        ]);
        // Delete the performance documents
        await performanceModel_1.default.deleteMany({ _id: { $in: perfIds } });
        // Recalculate totalPerformance for each affected student
        await Promise.all(affectedStudents.map(async (sid) => {
            if (!sid)
                return;
            const remaining = await performanceModel_1.default
                .find({ student: sid })
                .select("performanceRating")
                .lean();
            const ratings = (remaining || [])
                .map((p) => typeof p.performanceRating === "number" &&
                !isNaN(p.performanceRating)
                ? p.performanceRating
                : null)
                .filter((r) => r !== null);
            const avg = ratings.length > 0
                ? ratings.reduce((a, b) => a + b, 0) / ratings.length
                : 0;
            await studentModel_1.default.findByIdAndUpdate(sid, { totalPerformance: avg }, { new: true });
        }));
        return res
            .status(200)
            .json({
            message: "Selected students performances deleted successfully",
            status: 200,
        });
    }
    catch (error) {
        return res
            .status(500)
            .json({
            message: "Error deleting selected students performances",
            data: error?.message,
            status: 500,
        });
    }
};
exports.deleteSelectedStudentsFromQuiz = deleteSelectedStudentsFromQuiz;
