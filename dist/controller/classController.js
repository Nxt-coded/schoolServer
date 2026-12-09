"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.viewClassPositions = exports.setTopStudents = exports.studentOfWeek = exports.viewClassTopStudent = exports.deleteSchoolClass = exports.updateSchoolClass1stFee = exports.updateSchoolClassTeacher = exports.updateSchoolClassName = exports.viewClassRM = exports.viewOneClassRM = exports.viewSchoolClasses = exports.viewSchoolClassesByName = exports.viewClassesBySubject = exports.mergeLinkedStudentsForClassroom = exports.mergeLinkedSubjectsForClassroom = exports.relinkOrphanedSubjectsForClassroom = exports.getClassRefId = exports.normalizeClassLabel = exports.viewClassesByStudent = exports.viewClassesByTimeTable = exports.updateSchoolClassesPerformance = exports.createBulkSchoolClassroom = exports.createSchoolClasses = void 0;
const schoolModel_1 = __importDefault(require("../model/schoolModel"));
const subjectModel_1 = __importDefault(require("../model/subjectModel"));
const mongoose_1 = require("mongoose");
const classroomModel_1 = __importDefault(require("../model/classroomModel"));
const staffModel_1 = __importDefault(require("../model/staffModel"));
const lodash_1 = __importDefault(require("lodash"));
const studentModel_1 = __importDefault(require("../model/studentModel"));
const cardReportModel_1 = __importDefault(require("../model/cardReportModel"));
const csvtojson_1 = __importDefault(require("csvtojson"));
const node_fs_1 = __importDefault(require("node:fs"));
const createSchoolClasses = async (req, res) => {
    try {
        const { schoolID } = req.params;
        const { classTeacherName, className, class2ndFee, class3rdFee, class1stFee, } = req.body;
        const school = await schoolModel_1.default.findById(schoolID).populate({
            path: "classRooms",
        });
        const trimmedClassName = typeof className === "string" ? className.trim() : "";
        const normalizedInputClassName = (0, exports.normalizeClassLabel)(trimmedClassName);
        if (!normalizedInputClassName) {
            return res.status(400).json({
                message: "class name is required",
                status: 400,
            });
        }
        const checkClass = school?.classRooms.some((el) => {
            return (0, exports.normalizeClassLabel)(el?.className) === normalizedInputClassName;
        });
        if (school && school.status === "school-admin") {
            if (!checkClass) {
                const classes = await classroomModel_1.default.create({
                    schoolName: school.schoolName,
                    classTeacherName,
                    className: trimmedClassName,
                    class2ndFee,
                    class3rdFee,
                    class1stFee,
                    schoolIDs: schoolID,
                    presentTerm: school?.presentTerm,
                });
                school.historys.push(new mongoose_1.Types.ObjectId(classes._id));
                school.classRooms.push(new mongoose_1.Types.ObjectId(classes._id));
                await school.save();
                await (0, exports.relinkOrphanedSubjectsForClassroom)(school, classes);
                return res.status(201).json({
                    message: "classes created successfully",
                    data: classes,
                    status: 201,
                });
            }
            else {
                return res.status(404).json({
                    message: "duplicated class name",
                    status: 404,
                });
            }
        }
        else {
            return res.status(404).json({
                message: "unable to read school",
                status: 404,
            });
        }
    }
    catch (error) {
        return res.status(404).json({
            message: "Error creating school session",
            status: 404,
            error,
        });
    }
};
exports.createSchoolClasses = createSchoolClasses;
const createBulkSchoolClassroom = async (req, res) => {
    try {
        const { schoolID } = req.params;
        if (!req.file) {
            return res.status(400).json({
                message: "No file uploaded",
                status: 400,
            });
        }
        const school = await schoolModel_1.default.findById(schoolID).populate({
            path: "classRooms",
        });
        if (!school || school.status !== "school-admin") {
            // clean up file if school not found or unauthorized
            if (node_fs_1.default.existsSync(req.file.path))
                node_fs_1.default.unlinkSync(req.file.path);
            return res.status(404).json({
                message: "Unable to read school or unauthorized",
                status: 404,
            });
        }
        const csvData = await (0, csvtojson_1.default)().fromFile(req.file.path);
        const existingClassNames = new Set(school.classRooms
            .map((cl) => (0, exports.normalizeClassLabel)(cl?.className))
            .filter(Boolean));
        const newClassroomIds = [];
        const createdClasses = [];
        let skipCount = 0;
        for (let i of csvData) {
            const className = i?.className?.trim();
            const normalizedName = (0, exports.normalizeClassLabel)(className);
            if (!normalizedName)
                continue;
            if (existingClassNames.has(normalizedName)) {
                skipCount++;
                continue;
            }
            // Safe number parsing
            const parseFee = (val) => {
                if (!val)
                    return 0;
                const cleaned = String(val).replace(/,/g, "");
                const parsed = parseInt(cleaned);
                return isNaN(parsed) ? 0 : parsed;
            };
            const classes = await classroomModel_1.default.create({
                schoolName: school.schoolName,
                classTeacherName: i?.classTeacherName || "",
                className: className,
                class2ndFee: parseFee(i?.class2ndFee),
                class3rdFee: parseFee(i?.class3rdFee),
                class1stFee: parseFee(i?.class1stFee),
                schoolIDs: schoolID,
                presentTerm: school?.presentTerm,
            });
            newClassroomIds.push(new mongoose_1.Types.ObjectId(classes._id));
            createdClasses.push(classes);
            existingClassNames.add(normalizedName); // Prevent duplicates within the same CSV
        }
        // Update school document once
        if (newClassroomIds.length > 0) {
            await schoolModel_1.default.findByIdAndUpdate(schoolID, {
                $push: {
                    classRooms: { $each: newClassroomIds },
                    historys: { $each: newClassroomIds },
                },
            });
            for (const createdClass of createdClasses) {
                await (0, exports.relinkOrphanedSubjectsForClassroom)(school, createdClass);
            }
        }
        // Clean up the uploaded file safely
        if (node_fs_1.default.existsSync(req.file.path)) {
            node_fs_1.default.unlinkSync(req.file.path);
        }
        return res.status(201).json({
            message: `Process complete. Created: ${createdClasses.length}, Skipped: ${skipCount}`,
            data: createdClasses,
            status: 201,
        });
    }
    catch (error) {
        // Attempt clean up on error
        if (req.file && node_fs_1.default.existsSync(req.file.path)) {
            node_fs_1.default.unlinkSync(req.file.path);
        }
        return res.status(500).json({
            message: "Error processing bulk classroom upload",
            data: error.message,
            status: 500,
        });
    }
};
exports.createBulkSchoolClassroom = createBulkSchoolClassroom;
const updateSchoolClassesPerformance = async (req, res) => {
    try {
        const { schoolID, subjectID } = req.params;
        const { subjectTitle } = req.body;
        const school = await schoolModel_1.default.findById(schoolID);
        if (school && school.schoolName && school.status === "school-admin") {
            const subjects = await subjectModel_1.default.findByIdAndUpdate(subjectID, {
                subjectTitle,
            }, { new: true });
            return res.status(201).json({
                message: "subjects title updated successfully",
                data: subjects,
                status: 201,
            });
        }
        else {
            return res.status(404).json({
                message: "unable to read school",
                status: 404,
            });
        }
    }
    catch (error) {
        return res.status(404).json({
            message: "Error creating school session",
            status: 404,
        });
    }
};
exports.updateSchoolClassesPerformance = updateSchoolClassesPerformance;
const viewClassesByTimeTable = async (req, res) => {
    try {
        const { classID } = req.params;
        const schoolClasses = await classroomModel_1.default.findById(classID).populate({
            path: "timeTable",
            options: {
                sort: {
                    createdAt: -1,
                },
            },
        });
        return res.status(200).json({
            message: "finding classes by TimeTable",
            status: 200,
            data: schoolClasses,
        });
    }
    catch (error) {
        return res.status(404).json({
            message: "Error creating school class",
            status: 404,
            data: error.message,
        });
    }
};
exports.viewClassesByTimeTable = viewClassesByTimeTable;
const viewClassesByStudent = async (req, res) => {
    try {
        const { classID } = req.params;
        const schoolClasses = await classroomModel_1.default.findById(classID).populate({
            path: "students",
            options: {
                sort: {
                    createdAt: -1,
                },
            },
        });
        if (schoolClasses) {
            await (0, exports.mergeLinkedStudentsForClassroom)(classID, schoolClasses);
        }
        return res.status(200).json({
            message: "finding class students",
            status: 200,
            data: schoolClasses,
        });
    }
    catch (error) {
        return res.status(404).json({
            message: "Error creating school class",
            status: 404,
            data: error.message,
        });
    }
};
exports.viewClassesByStudent = viewClassesByStudent;
const normalizeClassLabel = (value) => String(value ?? "")
    .trim()
    .replace(/\s+/g, " ")
    .toLowerCase();
exports.normalizeClassLabel = normalizeClassLabel;
const getClassRefId = (subject) => {
    const rawRef = subject?.subjectClassID ||
        subject?.subjectClassIDs ||
        subject?.classID ||
        subject?.class ||
        (subject?.classDetails && typeof subject.classDetails === "object"
            ? subject.classDetails._id
            : subject?.classDetails);
    return rawRef ? String(rawRef) : "";
};
exports.getClassRefId = getClassRefId;
const relinkOrphanedSubjectsForClassroom = async (school, classroom, deletedClassID) => {
    const targetClassId = classroom?._id ? String(classroom._id) : "";
    const targetName = (0, exports.normalizeClassLabel)(classroom?.className);
    if (!targetClassId || !targetName) {
        return [];
    }
    const candidateFilters = [];
    if (Array.isArray(school?.subjects) && school.subjects.length > 0) {
        candidateFilters.push({ _id: { $in: school.subjects } });
    }
    if (deletedClassID) {
        candidateFilters.push({ subjectClassID: deletedClassID }, { subjectClassIDs: deletedClassID }, { classID: deletedClassID }, { class: deletedClassID }, { "classDetails._id": deletedClassID });
    }
    if (candidateFilters.length === 0) {
        return [];
    }
    const [candidates, currentTargetSubjects] = await Promise.all([
        subjectModel_1.default.find({ $or: candidateFilters }),
        subjectModel_1.default.find({
            $or: [
                { _id: { $in: classroom?.classSubjects || [] } },
                { subjectClassID: targetClassId },
                { subjectClassIDs: targetClassId },
                { classID: targetClassId },
            ],
        }),
    ]);
    const existingIds = new Set(currentTargetSubjects.map((s) => String(s._id)));
    const existingTitles = new Set(currentTargetSubjects
        .map((s) => (0, exports.normalizeClassLabel)(s?.subjectTitle))
        .filter(Boolean));
    const referencedClassIds = [
        ...new Set(candidates
            .map(exports.getClassRefId)
            .filter((id) => mongoose_1.Types.ObjectId.isValid(id) &&
            id !== targetClassId &&
            id !== String(deletedClassID || ""))),
    ];
    const liveClasses = referencedClassIds.length > 0
        ? await classroomModel_1.default
            .find({ _id: { $in: referencedClassIds } })
            .select("_id")
        : [];
    const liveClassSet = new Set(liveClasses.map((c) => String(c._id)));
    const relinkObjectIds = [];
    const relinkedIdStrings = [];
    for (const subject of candidates) {
        if (!subject?._id)
            continue;
        const subjectIdStr = String(subject._id);
        const refId = (0, exports.getClassRefId)(subject);
        const pointsToDeleted = Boolean(deletedClassID) && refId === String(deletedClassID);
        const matchesDesignation = (0, exports.normalizeClassLabel)(subject?.designated) === targetName;
        if (!matchesDesignation && !pointsToDeleted)
            continue;
        // Never steal a subject from another live classroom
        const isOrphan = !refId || refId === targetClassId || !liveClassSet.has(refId);
        if (!isOrphan)
            continue;
        const alreadyLinked = existingIds.has(subjectIdStr);
        const titleKey = (0, exports.normalizeClassLabel)(subject?.subjectTitle);
        // Avoid pulling a duplicate dead-class copy if target class already has a subject with the same title
        if (!alreadyLinked && titleKey && existingTitles.has(titleKey)) {
            continue;
        }
        relinkObjectIds.push(new mongoose_1.Types.ObjectId(subject._id));
        relinkedIdStrings.push(subjectIdStr);
        existingIds.add(subjectIdStr);
        if (titleKey)
            existingTitles.add(titleKey);
    }
    if (relinkObjectIds.length > 0) {
        await subjectModel_1.default.updateMany({ _id: { $in: relinkObjectIds } }, {
            $set: {
                subjectClassID: targetClassId,
                subjectClassIDs: targetClassId,
                classID: targetClassId,
                designated: classroom.className,
                class: classroom._id,
                classDetails: {
                    _id: classroom._id,
                    className: classroom.className,
                    schoolIDs: classroom.schoolIDs,
                },
            },
        });
        await classroomModel_1.default.findByIdAndUpdate(targetClassId, {
            $addToSet: { classSubjects: { $each: relinkObjectIds } },
        });
    }
    return relinkedIdStrings;
};
exports.relinkOrphanedSubjectsForClassroom = relinkOrphanedSubjectsForClassroom;
const ASSESSMENT_SUMMARY_SELECT = "_id term session status startExam startMidTest opensAt closesAt currentRound randomize subjectID subjectTitle quiz.instruction createdAt";
const mergeLinkedSubjectsForClassroom = async (classID, schoolClasses) => {
    const subjectsByID = new Map();
    for (const subject of schoolClasses.classSubjects || []) {
        if (subject?._id) {
            subjectsByID.set(subject._id.toString(), subject);
        }
    }
    const alreadyLoadedIds = [...subjectsByID.keys()];
    const linkedSubjects = await subjectModel_1.default
        .find({
        ...(alreadyLoadedIds.length > 0
            ? { _id: { $nin: alreadyLoadedIds } }
            : {}),
        $or: [
            { subjectClassID: classID },
            { subjectClassIDs: classID },
            { classID },
            { class: classID },
            { "classDetails._id": classID },
        ],
    })
        .populate({ path: "examination", select: ASSESSMENT_SUMMARY_SELECT })
        .populate({ path: "midTest", select: ASSESSMENT_SUMMARY_SELECT })
        .sort({ createdAt: -1 });
    for (const subject of linkedSubjects) {
        if (subject?._id) {
            subjectsByID.set(subject._id.toString(), subject);
        }
    }
    // Also include school subjects whose designated class matches and whose linked classroom no longer exists
    const targetName = (0, exports.normalizeClassLabel)(schoolClasses?.className);
    if (targetName) {
        const ownerSchoolId = schoolClasses?.schoolIDs || schoolClasses?.school;
        const ownerSchool = await schoolModel_1.default
            .findOne({
            $or: [
                ...(ownerSchoolId ? [{ _id: ownerSchoolId }] : []),
                { classRooms: schoolClasses._id },
                { classRM: schoolClasses._id },
            ],
        })
            .select("subjects");
        if (ownerSchool?.subjects?.length) {
            const remainingSchoolSubjectIds = ownerSchool.subjects.filter((id) => id && !subjectsByID.has(String(id)));
            // Query lightweight metadata first so we never populate exams across the whole school
            const designationCandidates = remainingSchoolSubjectIds.length > 0
                ? await subjectModel_1.default
                    .find({ _id: { $in: remainingSchoolSubjectIds } })
                    .select("_id subjectTitle designated subjectClassID subjectClassIDs classID class classDetails")
                    .lean()
                : [];
            const matchingByName = designationCandidates.filter((subject) => (0, exports.normalizeClassLabel)(subject?.designated) === targetName &&
                subject?._id &&
                !subjectsByID.has(subject._id.toString()));
            if (matchingByName.length > 0) {
                const referencedClassIds = [
                    ...new Set(matchingByName
                        .map(exports.getClassRefId)
                        .filter((id) => mongoose_1.Types.ObjectId.isValid(id))),
                ];
                const existingClasses = referencedClassIds.length > 0
                    ? await classroomModel_1.default
                        .find({ _id: { $in: referencedClassIds } })
                        .select("_id")
                        .lean()
                    : [];
                const existingClassSet = new Set(existingClasses.map((c) => String(c._id)));
                const existingTitleSet = new Set([...subjectsByID.values()]
                    .map((s) => (0, exports.normalizeClassLabel)(s?.subjectTitle))
                    .filter(Boolean));
                const qualifyingIds = [];
                for (const subject of matchingByName) {
                    const refId = (0, exports.getClassRefId)(subject);
                    const titleKey = (0, exports.normalizeClassLabel)(subject?.subjectTitle);
                    if ((!refId || !existingClassSet.has(refId)) &&
                        (!titleKey || !existingTitleSet.has(titleKey))) {
                        qualifyingIds.push(subject._id);
                        if (titleKey)
                            existingTitleSet.add(titleKey);
                    }
                }
                if (qualifyingIds.length > 0) {
                    const hydratedOrphans = await subjectModel_1.default
                        .find({ _id: { $in: qualifyingIds } })
                        .populate({ path: "examination", select: ASSESSMENT_SUMMARY_SELECT })
                        .populate({ path: "midTest", select: ASSESSMENT_SUMMARY_SELECT });
                    for (const subject of hydratedOrphans) {
                        if (subject?._id) {
                            subjectsByID.set(subject._id.toString(), subject);
                        }
                    }
                }
            }
        }
    }
    schoolClasses.classSubjects = [...subjectsByID.values()];
};
exports.mergeLinkedSubjectsForClassroom = mergeLinkedSubjectsForClassroom;
/**
 * Merges deduplicated classroom.students with any students linked via presentClassID
 * or orphaned/drifted classAssigned in the same school, and self-heals stale links.
 */
const mergeLinkedStudentsForClassroom = async (classID, schoolClasses, populateReportCard = false) => {
    if (!schoolClasses)
        return;
    const rawStudentIds = [];
    const studentsByID = new Map();
    for (const student of schoolClasses.students || []) {
        if (student?._id) {
            const idStr = String(student._id);
            rawStudentIds.push(idStr);
            if (!studentsByID.has(idStr)) {
                studentsByID.set(idStr, student);
            }
        }
    }
    const hasDuplicates = rawStudentIds.length !== studentsByID.size;
    const targetName = (0, exports.normalizeClassLabel)(schoolClasses?.className);
    const ownerSchoolId = schoolClasses?.schoolIDs || schoolClasses?.school;
    const ownerSchool = await schoolModel_1.default
        .findOne({
        $or: [
            ...(ownerSchoolId ? [{ _id: ownerSchoolId }] : []),
            { classRooms: schoolClasses._id },
            { classRM: schoolClasses._id },
        ],
    })
        .select("_id students classRooms")
        .lean();
    const schoolClassDocs = ownerSchool
        ? await classroomModel_1.default
            .find({
            $or: [
                ...(Array.isArray(ownerSchool.classRooms) &&
                    ownerSchool.classRooms.length > 0
                    ? [{ _id: { $in: ownerSchool.classRooms } }]
                    : []),
                { schoolIDs: String(ownerSchool._id) },
                { school: ownerSchool._id },
            ],
        })
            .select("_id className students")
            .lean()
        : [];
    const classMap = new Map();
    const activeClassNames = new Set();
    for (const cls of schoolClassDocs) {
        const cname = (0, exports.normalizeClassLabel)(cls?.className);
        if (cname)
            activeClassNames.add(cname);
        classMap.set(String(cls._id), {
            className: cname,
            studentSet: new Set((cls?.students || []).map((id) => String(id))),
        });
    }
    const existingIds = [...studentsByID.keys()].filter((id) => mongoose_1.Types.ObjectId.isValid(id));
    const existingObjIds = existingIds.map((id) => new mongoose_1.Types.ObjectId(id));
    let pidQuery = studentModel_1.default.find({
        ...(existingObjIds.length > 0 ? { _id: { $nin: existingObjIds } } : {}),
        presentClassID: {
            $in: [
                classID,
                ...(mongoose_1.Types.ObjectId.isValid(classID)
                    ? [new mongoose_1.Types.ObjectId(classID)]
                    : []),
            ],
        },
    });
    if (populateReportCard) {
        pidQuery = pidQuery.populate({ path: "reportCard" });
    }
    const byPresentClass = await pidQuery;
    const addedObjectIds = [];
    const stalePresentClassIds = [];
    for (const st of byPresentClass) {
        const idStr = String(st?._id || "");
        if (!idStr || studentsByID.has(idStr))
            continue;
        const stAssigned = (0, exports.normalizeClassLabel)(st?.classAssigned);
        if (stAssigned &&
            targetName &&
            stAssigned !== targetName &&
            activeClassNames.has(stAssigned)) {
            // Student was assigned to another active class in this school (e.g. promoted/repeated drift)
            continue;
        }
        studentsByID.set(idStr, st);
        if (mongoose_1.Types.ObjectId.isValid(idStr)) {
            addedObjectIds.push(new mongoose_1.Types.ObjectId(idStr));
        }
    }
    if (ownerSchool && targetName) {
        const currentLoadedIds = [...studentsByID.keys()]
            .filter((id) => mongoose_1.Types.ObjectId.isValid(id))
            .map((id) => new mongoose_1.Types.ObjectId(id));
        const schoolStudentFilters = [{ schoolIDs: String(ownerSchool._id) }];
        if (Array.isArray(ownerSchool.students) && ownerSchool.students.length > 0) {
            schoolStudentFilters.push({ _id: { $in: ownerSchool.students } });
        }
        const candidates = await studentModel_1.default
            .find({
            ...(currentLoadedIds.length > 0
                ? { _id: { $nin: currentLoadedIds } }
                : {}),
            $or: schoolStudentFilters,
        })
            .select("_id classAssigned presentClassID")
            .lean();
        const orphanIds = [];
        for (const candidate of candidates) {
            if ((0, exports.normalizeClassLabel)(candidate?.classAssigned) !== targetName)
                continue;
            const pid = candidate?.presentClassID
                ? String(candidate.presentClassID)
                : "";
            const pidInfo = pid ? classMap.get(pid) : undefined;
            const isMissingOrDrifted = !pidInfo ||
                (pidInfo.className !== targetName &&
                    !pidInfo.studentSet.has(String(candidate._id)));
            if (isMissingOrDrifted && mongoose_1.Types.ObjectId.isValid(String(candidate._id))) {
                orphanIds.push(new mongoose_1.Types.ObjectId(String(candidate._id)));
            }
        }
        if (orphanIds.length > 0) {
            let orphanQuery = studentModel_1.default.find({ _id: { $in: orphanIds } });
            if (populateReportCard) {
                orphanQuery = orphanQuery.populate({ path: "reportCard" });
            }
            const hydratedOrphans = await orphanQuery;
            for (const st of hydratedOrphans) {
                const idStr = String(st?._id || "");
                if (idStr && !studentsByID.has(idStr)) {
                    studentsByID.set(idStr, st);
                    addedObjectIds.push(new mongoose_1.Types.ObjectId(idStr));
                    stalePresentClassIds.push(new mongoose_1.Types.ObjectId(idStr));
                }
            }
        }
    }
    const mergedStudents = [...studentsByID.values()].sort((a, b) => {
        const aTime = a?.createdAt ? new Date(a.createdAt).getTime() : 0;
        const bTime = b?.createdAt ? new Date(b.createdAt).getTime() : 0;
        return bTime - aTime;
    });
    schoolClasses.students = mergedStudents;
    const repairTasks = [];
    if (hasDuplicates) {
        const uniqueObjectIds = mergedStudents
            .map((s) => s?._id)
            .filter((id) => id && mongoose_1.Types.ObjectId.isValid(String(id)))
            .map((id) => new mongoose_1.Types.ObjectId(String(id)));
        repairTasks.push(classroomModel_1.default.findByIdAndUpdate(classID, {
            $set: { students: uniqueObjectIds },
        }));
    }
    else if (addedObjectIds.length > 0) {
        repairTasks.push(classroomModel_1.default.findByIdAndUpdate(classID, {
            $addToSet: { students: { $each: addedObjectIds } },
        }));
    }
    if (stalePresentClassIds.length > 0) {
        repairTasks.push(studentModel_1.default.updateMany({ _id: { $in: stalePresentClassIds } }, { $set: { presentClassID: String(classID) } }));
    }
    if (repairTasks.length > 0) {
        await Promise.all(repairTasks).catch((err) => {
            console.error("Failed to repair classroom student links:", err);
        });
    }
};
exports.mergeLinkedStudentsForClassroom = mergeLinkedStudentsForClassroom;
const viewClassesBySubject = async (req, res) => {
    try {
        const { classID } = req.params;
        const schoolClasses = await classroomModel_1.default.findById(classID).populate({
            path: "classSubjects",
            options: {
                sort: {
                    createdAt: -1,
                },
            },
            populate: [
                {
                    path: "examination",
                    select: ASSESSMENT_SUMMARY_SELECT,
                },
                {
                    path: "midTest",
                    select: ASSESSMENT_SUMMARY_SELECT,
                },
            ],
        });
        if (!schoolClasses) {
            return res.status(404).json({
                message: "School class not found",
                status: 404,
            });
        }
        await (0, exports.mergeLinkedSubjectsForClassroom)(classID, schoolClasses);
        return res.status(200).json({
            message: "finding classes by Name",
            status: 200,
            data: schoolClasses,
        });
    }
    catch (error) {
        return res.status(404).json({
            message: "Error creating school class",
            status: 404,
            data: error.message,
        });
    }
};
exports.viewClassesBySubject = viewClassesBySubject;
const viewSchoolClassesByName = async (req, res) => {
    try {
        const { className } = req.body;
        const schoolClasses = await classroomModel_1.default.findOne({ className }).populate({
            path: "classSubjects",
        });
        return res.status(200).json({
            message: "finding classes by Name",
            status: 200,
            data: schoolClasses,
        });
    }
    catch (error) {
        return res.status(404).json({
            message: "Error creating school class",
            status: 404,
            data: error.message,
        });
    }
};
exports.viewSchoolClassesByName = viewSchoolClassesByName;
const viewSchoolClasses = async (req, res) => {
    try {
        const { schoolID } = req.params;
        const schoolClasses = await schoolModel_1.default.findById(schoolID).populate({
            path: "classRooms",
            options: {
                sort: {
                    createdAt: -1,
                },
            },
            populate: {
                path: "classSubjects",
            },
        });
        if (!schoolClasses) {
            return res.status(404).json({
                message: "School not found",
                status: 404,
            });
        }
        const classrooms = schoolClasses.classRooms || [];
        const classroomIDs = classrooms.map((classroom) => classroom._id.toString());
        const referencedSubjectIDs = classrooms.flatMap((classroom) => (classroom.classSubjects || []).map((subject) => (subject._id || subject).toString()));
        const linkedSubjects = await subjectModel_1.default.find({
            $or: [
                { subjectClassID: { $in: classroomIDs } },
                { subjectClassIDs: { $in: classroomIDs } },
                { classID: { $in: classroomIDs } },
                { class: { $in: classroomIDs } },
                { "classDetails._id": { $in: classroomIDs } },
                { _id: { $in: referencedSubjectIDs } },
            ],
        });
        for (const classroom of classrooms) {
            const classroomID = classroom._id.toString();
            const subjectMap = new Map();
            for (const subject of classroom.classSubjects || []) {
                subjectMap.set(subject._id.toString(), subject);
            }
            for (const subject of linkedSubjects) {
                const classDetails = subject.classDetails;
                const linkedClassIDs = [
                    subject.subjectClassID?.toString(),
                    subject.subjectClassIDs?.toString(),
                    subject.classID?.toString(),
                    subject.class?.toString(),
                    classDetails?._id?.toString(),
                ];
                if (linkedClassIDs.includes(classroomID) ||
                    referencedSubjectIDs.includes(subject._id.toString()) &&
                        (classroom.classSubjects || []).some((classSubject) => (classSubject._id || classSubject).toString() ===
                            subject._id.toString())) {
                    subjectMap.set(subject._id.toString(), subject);
                }
            }
            classroom.classSubjects = [...subjectMap.values()];
        }
        return res.status(200).json({
            message: "School classes found",
            status: 200,
            data: schoolClasses,
        });
    }
    catch (error) {
        return res.status(404).json({
            message: "Error creating school class",
            status: 404,
            data: error.message,
        });
    }
};
exports.viewSchoolClasses = viewSchoolClasses;
const viewOneClassRM = async (req, res) => {
    try {
        const { classID } = req.params;
        const schoolClasses = await classroomModel_1.default.findById(classID);
        return res.status(200).json({
            message: "School's class info found",
            status: 200,
            data: schoolClasses,
        });
    }
    catch (error) {
        return res.status(404).json({
            message: "Error creating school class info",
            status: 404,
            data: error.message,
        });
    }
};
exports.viewOneClassRM = viewOneClassRM;
const viewClassRM = async (req, res) => {
    try {
        const { classID } = req.params;
        const schoolClasses = await classroomModel_1.default.findById(classID).populate({
            path: "classSubjects",
            populate: [
                {
                    path: "examination",
                    select: ASSESSMENT_SUMMARY_SELECT,
                },
                {
                    path: "midTest",
                    select: ASSESSMENT_SUMMARY_SELECT,
                },
            ],
        });
        if (!schoolClasses) {
            return res.status(404).json({
                message: "School class not found",
                status: 404,
            });
        }
        await (0, exports.mergeLinkedSubjectsForClassroom)(classID, schoolClasses);
        return res.status(200).json({
            message: "School classes info found",
            status: 200,
            data: schoolClasses,
        });
    }
    catch (error) {
        return res.status(404).json({
            message: "Error creating school class info",
            status: 404,
            data: error.message,
        });
    }
};
exports.viewClassRM = viewClassRM;
const updateSchoolClassName = async (req, res) => {
    try {
        const { schoolID, classID } = req.params;
        const rawClassName = req.body?.className;
        const trimmedClassName = typeof rawClassName === "string" ? rawClassName.trim() : "";
        if (!trimmedClassName) {
            return res.status(400).json({
                message: "class name is required",
                status: 400,
            });
        }
        const school = await schoolModel_1.default.findById(schoolID).populate({
            path: "classRooms",
        });
        if (school && school.schoolName && school.status === "school-admin") {
            const normalizedTargetName = (0, exports.normalizeClassLabel)(trimmedClassName);
            const duplicateClass = (school.classRooms || []).some((el) => String(el?._id || el) !== String(classID) &&
                (0, exports.normalizeClassLabel)(el?.className) === normalizedTargetName);
            if (duplicateClass) {
                return res.status(409).json({
                    message: "duplicated class name",
                    status: 409,
                });
            }
            const subjects = await classroomModel_1.default.findByIdAndUpdate(classID, {
                className: trimmedClassName,
            }, { new: true });
            for (let i of school.students) {
                let student = await studentModel_1.default.findById(i);
                if (student?.presentClassID === classID) {
                    await studentModel_1.default.findByIdAndUpdate(i, { classAssigned: trimmedClassName }, { new: true });
                }
            }
            for (let i of school.staff) {
                let staff = await staffModel_1.default.findById(i);
                if (!staff)
                    continue;
                const isPresentClassTeacher = staff?.presentClassID === classID;
                const hasClassAssigned = (staff?.classesAssigned || []).some((el) => String(el?.classID || "") === String(classID));
                const hasSubjectAssigned = (staff?.subjectAssigned || []).some((el) => String(el?.classID || "") === String(classID));
                if (isPresentClassTeacher || hasClassAssigned || hasSubjectAssigned) {
                    const updatePayload = {};
                    if (isPresentClassTeacher || hasClassAssigned) {
                        const filteredClasses = (staff?.classesAssigned || []).filter((el) => String(el?.classID || "") !== String(classID));
                        updatePayload.classesAssigned = [
                            ...filteredClasses,
                            { className: trimmedClassName, classID },
                        ];
                    }
                    if (hasSubjectAssigned) {
                        updatePayload.subjectAssigned = (staff?.subjectAssigned || []).map((el) => String(el?.classID || "") === String(classID)
                            ? {
                                ...(typeof el?.toObject === "function" ? el.toObject() : el),
                                classMeant: trimmedClassName,
                            }
                            : el);
                    }
                    await staffModel_1.default.findByIdAndUpdate(i, updatePayload, { new: true });
                }
            }
            const classSubjectIDs = subjects?.classSubjects || [];
            const subjectMatchFilters = [
                { _id: { $in: classSubjectIDs } },
                { subjectClassID: classID },
                { subjectClassIDs: classID },
                { classID: classID },
            ];
            if (mongoose_1.Types.ObjectId.isValid(classID)) {
                subjectMatchFilters.push({ class: new mongoose_1.Types.ObjectId(classID) });
            }
            await subjectModel_1.default.updateMany({ $or: subjectMatchFilters }, {
                $set: {
                    designated: trimmedClassName,
                    "classDetails.className": trimmedClassName,
                },
            });
            return res.status(201).json({
                message: "class name updated successfully",
                data: subjects,
                status: 201,
            });
        }
        else {
            return res.status(404).json({
                message: "unable to read school",
                status: 404,
            });
        }
    }
    catch (error) {
        return res.status(404).json({
            message: "Error creating updating class name",
            status: 404,
        });
    }
};
exports.updateSchoolClassName = updateSchoolClassName;
const updateSchoolClassTeacher = async (req, res) => {
    try {
        const { schoolID, classID } = req.params;
        const classTeacherName = typeof req.body.classTeacherName === "string"
            ? req.body.classTeacherName.trim()
            : "";
        const school = await schoolModel_1.default.findById(schoolID);
        if (!school || !school.schoolName || school.status !== "school-admin") {
            return res.status(404).json({
                message: "Unable to find school",
                status: 404,
            });
        }
        const schoolClassroomIDs = [
            ...(school.classRooms || []),
            ...(school.classRM || []),
            ...(school.classes || []),
        ]
            .map((c) => typeof c === "object" && c?._id ? String(c._id) : String(c))
            .filter(Boolean);
        let classroom = await classroomModel_1.default.findOne({
            _id: classID,
            $or: [
                { schoolIDs: schoolID },
                { school: schoolID },
                ...(schoolClassroomIDs.includes(String(classID))
                    ? [{ _id: classID }]
                    : []),
            ],
        });
        if (!classroom) {
            const candidate = await classroomModel_1.default.findById(classID);
            if (candidate) {
                const belongsViaTeacher = await staffModel_1.default.exists({
                    schoolIDs: schoolID,
                    $or: [
                        { "classesAssigned.classID": String(classID) },
                        ...(candidate.teacherID ? [{ _id: candidate.teacherID }] : []),
                    ],
                });
                if (belongsViaTeacher)
                    classroom = candidate;
            }
        }
        if (!classroom) {
            return res.status(404).json({
                message: "Unable to find classroom for this school",
                status: 404,
            });
        }
        const nextTeacher = classTeacherName
            ? await staffModel_1.default.findOne({
                staffName: classTeacherName,
                schoolIDs: schoolID,
            })
            : null;
        if (classTeacherName && !nextTeacher) {
            return res.status(404).json({
                message: "Unable to find teacher in this school",
                status: 404,
            });
        }
        const previousTeacherConditions = [
            { "classesAssigned.classID": String(classID) },
        ];
        if (classroom.teacherID) {
            previousTeacherConditions.push({ _id: classroom.teacherID });
        }
        let previousTeachers = await staffModel_1.default.find({
            schoolIDs: schoolID,
            $or: previousTeacherConditions,
        });
        if (previousTeachers.length === 0 && classroom.classTeacherName) {
            const previousTeacher = await staffModel_1.default.findOne({
                staffName: classroom.classTeacherName,
                schoolIDs: schoolID,
            });
            if (previousTeacher)
                previousTeachers = [previousTeacher];
        }
        for (const previousTeacher of previousTeachers) {
            const remainingClasses = (previousTeacher.classesAssigned || []).filter((assignedClass) => String(assignedClass?.classID) !== String(classID));
            const teacherUpdate = {
                classesAssigned: remainingClasses,
            };
            if (String(previousTeacher.presentClassID) === String(classID)) {
                if (remainingClasses.length > 0) {
                    teacherUpdate.presentClassID = remainingClasses[0].classID || "";
                }
                else {
                    await staffModel_1.default.findByIdAndUpdate(previousTeacher._id, {
                        $set: { classesAssigned: remainingClasses },
                        $unset: { presentClassID: 1 },
                    });
                    continue;
                }
            }
            await staffModel_1.default.findByIdAndUpdate(previousTeacher._id, {
                $set: teacherUpdate,
            });
        }
        const updatedClassroom = await classroomModel_1.default.findByIdAndUpdate(classID, {
            classTeacherName: nextTeacher ? classTeacherName : "",
            teacherID: nextTeacher ? String(nextTeacher._id) : "",
        }, { new: true });
        if (nextTeacher) {
            const assignedClasses = (nextTeacher.classesAssigned || []).filter((assignedClass) => String(assignedClass?.classID) !== String(classID));
            assignedClasses.push({
                className: classroom.className,
                classID: String(classID),
            });
            await staffModel_1.default.findByIdAndUpdate(nextTeacher._id, {
                classesAssigned: assignedClasses,
                presentClassID: String(classID),
            }, { new: true });
        }
        return res.status(201).json({
            message: nextTeacher
                ? "Class teacher updated successfully"
                : "Class teacher removed successfully",
            data: updatedClassroom,
            status: 201,
        });
    }
    catch (error) {
        console.error("Error updating class teacher:", error);
        return res.status(500).json({
            message: "Unable to update class teacher",
            status: 500,
        });
    }
};
exports.updateSchoolClassTeacher = updateSchoolClassTeacher;
const updateSchoolClass1stFee = async (req, res) => {
    try {
        const { schoolID, classID } = req.params;
        const { class1stFee, class2ndFee, class3rdFee } = req.body;
        const school = await schoolModel_1.default.findById(schoolID);
        const getClass = await classroomModel_1.default.findById(classID);
        if (school && school.schoolName && school.status === "school-admin") {
            if (getClass) {
                const update = await classroomModel_1.default.findByIdAndUpdate(getClass._id, {
                    class1stFee,
                    class2ndFee,
                    class3rdFee,
                }, { new: true });
                // After updating class fees, reflect the change on students in this class.
                // Determine which term is active on the class and set students' classTermFee accordingly.
                try {
                    const term = update?.presentTerm;
                    const feeForTerm = term === "1st Term"
                        ? update?.class1stFee
                        : term === "2nd Term"
                            ? update?.class2ndFee
                            : term === "3rd Term"
                                ? update?.class3rdFee
                                : null;
                    if (feeForTerm !== null && feeForTerm !== undefined) {
                        await studentModel_1.default.updateMany({ presentClassID: classID }, { $set: { classTermFee: feeForTerm } });
                    }
                }
                catch (err) {
                    // Log but don't fail the entire request — the class fees were updated.
                    console.error("Failed to update students' classTermFee:", err?.message || err);
                }
                return res.status(201).json({
                    message: "class term fee updated successfully",
                    data: update,
                    status: 201,
                });
            }
            else {
                return res.status(404).json({
                    message: "unable to find class",
                    status: 404,
                });
            }
        }
        else {
            return res.status(404).json({
                message: "unable to read school",
                status: 404,
            });
        }
    }
    catch (error) {
        return res.status(404).json({
            message: "Error creating school session",
            status: 404,
            data: error.message,
        });
    }
};
exports.updateSchoolClass1stFee = updateSchoolClass1stFee;
const deleteSchoolClass = async (req, res) => {
    try {
        const { schoolID, classID } = req.params;
        const school = await schoolModel_1.default.findById(schoolID);
        if (school && school.schoolName && school.status === "school-admin") {
            const deletedClass = await classroomModel_1.default.findByIdAndDelete(classID);
            if (deletedClass?._id) {
                school.classRooms.pull(new mongoose_1.Types.ObjectId(deletedClass._id));
            }
            await school.save();
            if (deletedClass) {
                const deletedNameNorm = (0, exports.normalizeClassLabel)(deletedClass.className);
                const remainingClassIds = (school.classRooms || [])
                    .map((id) => String(id?._id || id))
                    .filter((id) => mongoose_1.Types.ObjectId.isValid(id) && id !== String(classID));
                const remainingClasses = remainingClassIds.length > 0
                    ? await classroomModel_1.default.find({ _id: { $in: remainingClassIds } })
                    : [];
                const survivingSibling = deletedNameNorm
                    ? remainingClasses.find((c) => (0, exports.normalizeClassLabel)(c?.className) === deletedNameNorm)
                    : null;
                if (survivingSibling) {
                    await (0, exports.relinkOrphanedSubjectsForClassroom)(school, survivingSibling, String(classID));
                }
                else {
                    // Preserve `designated` so recreating the class auto-reattaches these subjects cleanly
                    await subjectModel_1.default.updateMany({
                        $or: [
                            { subjectClassID: classID },
                            { subjectClassIDs: classID },
                            { classID: classID },
                            { class: classID },
                            { "classDetails._id": classID },
                        ],
                    }, {
                        $set: {
                            subjectClassID: "",
                            subjectClassIDs: "",
                            classID: "",
                        },
                        $unset: {
                            class: "",
                            classDetails: "",
                        },
                    });
                }
            }
            return res.status(201).json({
                message: "class deleted successfully",
                data: deletedClass,
                status: 201,
            });
        }
        else {
            return res.status(404).json({
                message: "unable to read school",
                status: 404,
            });
        }
    }
    catch (error) {
        return res.status(404).json({
            message: "Error creating school session",
            status: 404,
        });
    }
};
exports.deleteSchoolClass = deleteSchoolClass;
const viewClassTopStudent = async (req, res) => {
    try {
        const { classID } = req.params;
        const schoolClasses = await classroomModel_1.default.findById(classID).populate({
            path: "students",
            options: {
                sort: {
                    createdAt: -1,
                },
            },
        });
        if (schoolClasses) {
            await (0, exports.mergeLinkedStudentsForClassroom)(classID, schoolClasses);
        }
        const rate = lodash_1.default.orderBy(schoolClasses?.students, ["totalPerformance"], ["desc"]);
        return res.status(200).json({
            message: "finding class students top performance!",
            status: 200,
            data: rate,
        });
    }
    catch (error) {
        return res.status(404).json({
            message: "Error creating school class",
            status: 404,
            data: error.message,
        });
    }
};
exports.viewClassTopStudent = viewClassTopStudent;
const studentOfWeek = async (req, res) => {
    try {
        const { teacherID } = req.params;
        const { studentName, remark } = req.body;
        const teacher = await staffModel_1.default.findById(teacherID);
        const classRM = await classroomModel_1.default
            .findById(teacher?.presentClassID)
            .populate({
            path: "students",
        });
        const getStudent = classRM?.students.find((el) => {
            return (`${el.studentFirstName}` === studentName.trim().split(" ")[0] &&
                `${el.studentLastName}` === studentName.trim().split(" ")[1]);
        });
        const studentData = await studentModel_1.default.findById(getStudent?._id);
        if (teacher?.status === "school-teacher" && classRM && studentData) {
            const week = await classroomModel_1.default.findByIdAndUpdate(classRM?._id, {
                weekStudent: {
                    student: studentData,
                    remark,
                },
            }, { new: true });
            return res.status(201).json({
                message: "student of the week awarded",
                status: 201,
                data: week,
            });
        }
        else {
            return res.status(404).json({
                message: "student 2nd fees not found",
                status: 404,
            });
        }
    }
    catch (error) {
        return res.status(404).json({
            message: "Error creating school students",
            status: 404,
        });
    }
};
exports.studentOfWeek = studentOfWeek;
const setTopStudents = async (req, res) => {
    try {
        const { teacherID } = req.params;
        const { topStudents } = req.body;
        const teacher = await staffModel_1.default.findById(teacherID);
        const classRM = await classroomModel_1.default.findById(teacher?.presentClassID);
        if (teacher?.status === "school-teacher" && classRM) {
            const updatedClass = await classroomModel_1.default.findByIdAndUpdate(classRM?._id, {
                topStudents,
            }, { new: true });
            return res.status(201).json({
                message: "top students set successfully",
                status: 201,
                data: updatedClass,
            });
        }
        else {
            return res.status(404).json({
                message: "teacher or class not found",
                status: 404,
            });
        }
    }
    catch (error) {
        return res.status(404).json({
            message: "Error setting top students",
            status: 404,
        });
    }
};
exports.setTopStudents = setTopStudents;
/**
 * GET /view-class-positions/:classID?source=historical|report|mid&term=&session=
 * source defaults to 'historical'.
 * Computes positions for students in a class based on chosen source's total points.
 */
const viewClassPositions = async (req, res) => {
    try {
        const { classID } = req.params;
        // Always use report card (cardReportModel) for ranking.
        const { term, session } = req.query;
        // populate students and their reportCard entries so we can inspect per-student reports
        const classDoc = await classroomModel_1.default.findById(classID).populate({
            path: "students",
            populate: { path: "reportCard" },
        });
        if (!classDoc) {
            return res.status(404).json({ message: "Class not found", status: 404 });
        }
        await (0, exports.mergeLinkedStudentsForClassroom)(classID, classDoc, true);
        const students = classDoc.students || [];
        // Helper to get numeric score for a student using report cards only.
        const getScoreForStudent = async (student) => {
            try {
                // Prefer using populated student.reportCard if available
                const reports = Array.isArray(student?.reportCard)
                    ? student.reportCard
                    : [];
                // filter candidate reports by class, term (classInfo), and session when provided
                const candidates = reports.filter((r) => {
                    if (!r)
                        return false;
                    // r may be an ObjectId if not populated
                    if (typeof r === "string" || r instanceof mongoose_1.Types.ObjectId)
                        return false;
                    if (classID && r.classes && `${r.classes}` !== `${classID}`)
                        return false;
                    if (term && r.classInfo && `${r.classInfo}` !== `${term}`)
                        return false;
                    if (session && r.session && `${r.session}` !== `${session}`)
                        return false;
                    return true;
                });
                // choose most recent candidate if any
                let chosen = null;
                if (candidates.length > 0) {
                    chosen = candidates.sort((a, b) => {
                        const ta = a?.createdAt ? new Date(a.createdAt).getTime() : 0;
                        const tb = b?.createdAt ? new Date(b.createdAt).getTime() : 0;
                        return tb - ta;
                    })[0];
                }
                else {
                    // fallback to querying report collection directly (in case student's reportCard wasn't populated)
                    const q = { student: student._id };
                    if (classID)
                        q.classes = classID;
                    if (term)
                        q.classInfo = term;
                    if (session)
                        q.session = session;
                    chosen = await cardReportModel_1.default.findOne(q).sort({ createdAt: -1 });
                }
                if (!chosen)
                    return 0;
                // If points already set on the report, use it
                if (typeof chosen.points === "number" && chosen.points > 0) {
                    return chosen.points;
                }
                // Otherwise try to compute from result array (per-subject points)
                if (Array.isArray(chosen.result) && chosen.result.length > 0) {
                    const total = chosen.result.reduce((sum, r) => sum + (r.points || 0), 0);
                    const avg = total / chosen.result.length;
                    return Number.isFinite(avg) ? parseFloat(avg.toFixed(2)) : 0;
                }
                // last fallback
                return 0;
            }
            catch (e) {
                return 0;
            }
        };
        // Build array of { student, score }
        const scored = [];
        console.log("ed: ", students);
        for (const s of students) {
            // if historical/report/mid not present, fallback to student's totalPerformance
            const scoreFromModel = await getScoreForStudent(s);
            const fallback = typeof s.totalPerformance === "number" ? s.totalPerformance : 0;
            const score = scoreFromModel || fallback;
            scored.push({ student: s, score });
        }
        // Sort descending by score
        scored.sort((a, b) => b.score - a.score);
        // Assign positions, handling ties (same score -> same position)
        const ranked = scored.map((entry, idx) => ({
            position: 0,
            score: entry.score,
            student: entry.student,
        }));
        let currentPos = 1;
        for (let i = 0; i < ranked.length; i++) {
            if (i === 0) {
                ranked[i].position = currentPos;
            }
            else {
                if (ranked[i].score === ranked[i - 1].score) {
                    ranked[i].position = ranked[i - 1].position;
                }
                else {
                    ranked[i].position = i + 1;
                }
            }
        }
        const best = ranked.length ? ranked[0] : null;
        const worst = ranked.length ? ranked[ranked.length - 1] : null;
        return res.status(200).json({
            message: "Class positions computed",
            status: 200,
            data: { ranked, best, worst },
        });
    }
    catch (error) {
        return res.status(500).json({
            message: "Error computing positions",
            error: error.message,
            status: 500,
        });
    }
};
exports.viewClassPositions = viewClassPositions;
