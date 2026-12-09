import { Request, Response } from "express";
import schoolModel from "../model/schoolModel";
import subjectModel from "../model/subjectModel";
import { Types } from "mongoose";
import classroomModel from "../model/classroomModel";
import staffModel from "../model/staffModel";
import lodash from "lodash";
import studentModel from "../model/studentModel";
import cardReportModel from "../model/cardReportModel";
import { log } from "console";

import csv from "csvtojson";
import moment from "moment";
import fs from "node:fs";
import path from "node:path";
import crypto from "crypto";

export const createSchoolClasses = async (
  req: Request,
  res: Response
): Promise<Response> => {
  try {
    const { schoolID } = req.params;
    const {
      classTeacherName,
      className,
      class2ndFee,
      class3rdFee,
      class1stFee,
    } = req.body;

    const school = await schoolModel.findById(schoolID).populate({
      path: "classRooms",
    });

    const trimmedClassName =
      typeof className === "string" ? className.trim() : "";
    const normalizedInputClassName = normalizeClassLabel(trimmedClassName);

    if (!normalizedInputClassName) {
      return res.status(400).json({
        message: "class name is required",
        status: 400,
      });
    }

    const checkClass = school?.classRooms.some((el: any) => {
      return normalizeClassLabel(el?.className) === normalizedInputClassName;
    });

    if (school && school.status === "school-admin") {
      if (!checkClass) {
        const classes = await classroomModel.create({
          schoolName: school.schoolName,
          classTeacherName,
          className: trimmedClassName,
          class2ndFee,
          class3rdFee,
          class1stFee,
          schoolIDs: schoolID,
          presentTerm: school?.presentTerm,
        });

        school.historys.push(new Types.ObjectId(classes._id));
        school.classRooms.push(new Types.ObjectId(classes._id));

        await school.save();
        await relinkOrphanedSubjectsForClassroom(school, classes);

        return res.status(201).json({
          message: "classes created successfully",
          data: classes,
          status: 201,
        });
      } else {
        return res.status(404).json({
          message: "duplicated class name",
          status: 404,
        });
      }
    } else {
      return res.status(404).json({
        message: "unable to read school",
        status: 404,
      });
    }
  } catch (error: any) {
    return res.status(404).json({
      message: "Error creating school session",
      status: 404,
      error,
    });
  }
};

export const createBulkSchoolClassroom = async (
  req: Request | any,
  res: Response
): Promise<Response> => {
  try {
    const { schoolID } = req.params;

    if (!req.file) {
      return res.status(400).json({
        message: "No file uploaded",
        status: 400,
      });
    }

    const school = await schoolModel.findById(schoolID).populate({
      path: "classRooms",
    });

    if (!school || school.status !== "school-admin") {
      // clean up file if school not found or unauthorized
      if (fs.existsSync(req.file.path)) fs.unlinkSync(req.file.path);
      return res.status(404).json({
        message: "Unable to read school or unauthorized",
        status: 404,
      });
    }

    const csvData = await csv().fromFile(req.file.path);
    const existingClassNames = new Set(
      school.classRooms
        .map((cl: any) => normalizeClassLabel(cl?.className))
        .filter(Boolean)
    );

    const newClassroomIds: Types.ObjectId[] = [];
    const createdClasses: any[] = [];
    let skipCount = 0;

    for (let i of csvData) {
      const className = i?.className?.trim();
      const normalizedName = normalizeClassLabel(className);
      if (!normalizedName) continue;

      if (existingClassNames.has(normalizedName)) {
        skipCount++;
        continue;
      }

      // Safe number parsing
      const parseFee = (val: any) => {
        if (!val) return 0;
        const cleaned = String(val).replace(/,/g, "");
        const parsed = parseInt(cleaned);
        return isNaN(parsed) ? 0 : parsed;
      };

      const classes = await classroomModel.create({
        schoolName: school.schoolName,
        classTeacherName: i?.classTeacherName || "",
        className: className,
        class2ndFee: parseFee(i?.class2ndFee),
        class3rdFee: parseFee(i?.class3rdFee),
        class1stFee: parseFee(i?.class1stFee),
        schoolIDs: schoolID,
        presentTerm: school?.presentTerm,
      });

      newClassroomIds.push(new Types.ObjectId(classes._id));
      createdClasses.push(classes);
      existingClassNames.add(normalizedName); // Prevent duplicates within the same CSV
    }

    // Update school document once
    if (newClassroomIds.length > 0) {
      await schoolModel.findByIdAndUpdate(schoolID, {
        $push: {
          classRooms: { $each: newClassroomIds },
          historys: { $each: newClassroomIds },
        },
      });

      for (const createdClass of createdClasses) {
        await relinkOrphanedSubjectsForClassroom(school, createdClass);
      }
    }

    // Clean up the uploaded file safely
    if (fs.existsSync(req.file.path)) {
      fs.unlinkSync(req.file.path);
    }

    return res.status(201).json({
      message: `Process complete. Created: ${createdClasses.length}, Skipped: ${skipCount}`,
      data: createdClasses,
      status: 201,
    });
  } catch (error: any) {
    // Attempt clean up on error
    if (req.file && fs.existsSync(req.file.path)) {
      fs.unlinkSync(req.file.path);
    }
    return res.status(500).json({
      message: "Error processing bulk classroom upload",
      data: error.message,
      status: 500,
    });
  }
};

export const updateSchoolClassesPerformance = async (
  req: Request,
  res: Response
): Promise<Response> => {
  try {
    const { schoolID, subjectID } = req.params;
    const { subjectTitle } = req.body;

    const school = await schoolModel.findById(schoolID);

    if (school && school.schoolName && school.status === "school-admin") {
      const subjects = await subjectModel.findByIdAndUpdate(
        subjectID,
        {
          subjectTitle,
        },
        { new: true }
      );

      return res.status(201).json({
        message: "subjects title updated successfully",
        data: subjects,
        status: 201,
      });
    } else {
      return res.status(404).json({
        message: "unable to read school",
        status: 404,
      });
    }
  } catch (error) {
    return res.status(404).json({
      message: "Error creating school session",
      status: 404,
    });
  }
};

export const viewClassesByTimeTable = async (
  req: Request,
  res: Response
): Promise<Response> => {
  try {
    const { classID } = req.params;

    const schoolClasses = await classroomModel.findById(classID).populate({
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
  } catch (error: any) {
    return res.status(404).json({
      message: "Error creating school class",
      status: 404,
      data: error.message,
    });
  }
};

export const viewClassesByStudent = async (
  req: Request,
  res: Response
): Promise<Response> => {
  try {
    const { classID } = req.params;

    const schoolClasses = await classroomModel.findById(classID).populate({
      path: "students",
      options: {
        sort: {
          createdAt: -1,
        },
      },
    });

    if (schoolClasses) {
      await mergeLinkedStudentsForClassroom(classID, schoolClasses);
    }

    return res.status(200).json({
      message: "finding class students",
      status: 200,
      data: schoolClasses,
    });
  } catch (error: any) {
    return res.status(404).json({
      message: "Error creating school class",
      status: 404,
      data: error.message,
    });
  }
};

export const normalizeClassLabel = (value: unknown) =>
  String(value ?? "")
    .trim()
    .replace(/\s+/g, " ")
    .toLowerCase();

export const getClassRefId = (subject: any): string => {
  const rawRef =
    subject?.subjectClassID ||
    subject?.subjectClassIDs ||
    subject?.classID ||
    subject?.class ||
    (subject?.classDetails && typeof subject.classDetails === "object"
      ? subject.classDetails._id
      : subject?.classDetails);
  return rawRef ? String(rawRef) : "";
};

export const relinkOrphanedSubjectsForClassroom = async (
  school: any,
  classroom: any,
  deletedClassID?: string
): Promise<string[]> => {
  const targetClassId = classroom?._id ? String(classroom._id) : "";
  const targetName = normalizeClassLabel(classroom?.className);
  if (!targetClassId || !targetName) {
    return [];
  }

  const candidateFilters: any[] = [];
  if (Array.isArray(school?.subjects) && school.subjects.length > 0) {
    candidateFilters.push({ _id: { $in: school.subjects } });
  }
  if (deletedClassID) {
    candidateFilters.push(
      { subjectClassID: deletedClassID },
      { subjectClassIDs: deletedClassID },
      { classID: deletedClassID },
      { class: deletedClassID },
      { "classDetails._id": deletedClassID }
    );
  }
  if (candidateFilters.length === 0) {
    return [];
  }

  const [candidates, currentTargetSubjects] = await Promise.all([
    subjectModel.find({ $or: candidateFilters }),
    subjectModel.find({
      $or: [
        { _id: { $in: classroom?.classSubjects || [] } },
        { subjectClassID: targetClassId },
        { subjectClassIDs: targetClassId },
        { classID: targetClassId },
      ],
    }),
  ]);

  const existingIds = new Set(
    currentTargetSubjects.map((s: any) => String(s._id))
  );
  const existingTitles = new Set(
    currentTargetSubjects
      .map((s: any) => normalizeClassLabel(s?.subjectTitle))
      .filter(Boolean)
  );

  const referencedClassIds = [
    ...new Set(
      candidates
        .map(getClassRefId)
        .filter(
          (id) =>
            Types.ObjectId.isValid(id) &&
            id !== targetClassId &&
            id !== String(deletedClassID || "")
        )
    ),
  ];

  const liveClasses =
    referencedClassIds.length > 0
      ? await classroomModel
          .find({ _id: { $in: referencedClassIds } })
          .select("_id")
      : [];
  const liveClassSet = new Set(liveClasses.map((c: any) => String(c._id)));

  const relinkObjectIds: Types.ObjectId[] = [];
  const relinkedIdStrings: string[] = [];

  for (const subject of candidates) {
    if (!subject?._id) continue;
    const subjectIdStr = String(subject._id);
    const refId = getClassRefId(subject);
    const pointsToDeleted =
      Boolean(deletedClassID) && refId === String(deletedClassID);
    const matchesDesignation =
      normalizeClassLabel(subject?.designated) === targetName;

    if (!matchesDesignation && !pointsToDeleted) continue;

    // Never steal a subject from another live classroom
    const isOrphan = !refId || refId === targetClassId || !liveClassSet.has(refId);
    if (!isOrphan) continue;

    const alreadyLinked = existingIds.has(subjectIdStr);
    const titleKey = normalizeClassLabel(subject?.subjectTitle);
    // Avoid pulling a duplicate dead-class copy if target class already has a subject with the same title
    if (!alreadyLinked && titleKey && existingTitles.has(titleKey)) {
      continue;
    }

    relinkObjectIds.push(new Types.ObjectId(subject._id));
    relinkedIdStrings.push(subjectIdStr);
    existingIds.add(subjectIdStr);
    if (titleKey) existingTitles.add(titleKey);
  }

  if (relinkObjectIds.length > 0) {
    await subjectModel.updateMany(
      { _id: { $in: relinkObjectIds } },
      {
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
      }
    );

    await classroomModel.findByIdAndUpdate(targetClassId, {
      $addToSet: { classSubjects: { $each: relinkObjectIds } },
    });
  }

  return relinkedIdStrings;
};

const ASSESSMENT_SUMMARY_SELECT =
  "_id term session status startExam startMidTest opensAt closesAt currentRound randomize subjectID subjectTitle quiz.instruction createdAt";

export const mergeLinkedSubjectsForClassroom = async (
  classID: string,
  schoolClasses: any
) => {
  const subjectsByID = new Map<string, any>();
  for (const subject of schoolClasses.classSubjects || []) {
    if (subject?._id) {
      subjectsByID.set(subject._id.toString(), subject);
    }
  }

  const alreadyLoadedIds = [...subjectsByID.keys()];
  const linkedSubjects: any[] = await subjectModel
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
  const targetName = normalizeClassLabel(schoolClasses?.className);
  if (targetName) {
    const ownerSchoolId = schoolClasses?.schoolIDs || schoolClasses?.school;
    const ownerSchool: any = await schoolModel
      .findOne({
        $or: [
          ...(ownerSchoolId ? [{ _id: ownerSchoolId }] : []),
          { classRooms: schoolClasses._id },
          { classRM: schoolClasses._id },
        ],
      })
      .select("subjects");

    if (ownerSchool?.subjects?.length) {
      const remainingSchoolSubjectIds = ownerSchool.subjects.filter(
        (id: any) => id && !subjectsByID.has(String(id))
      );

      // Query lightweight metadata first so we never populate exams across the whole school
      const designationCandidates: any[] =
        remainingSchoolSubjectIds.length > 0
          ? await subjectModel
              .find({ _id: { $in: remainingSchoolSubjectIds } })
              .select(
                "_id subjectTitle designated subjectClassID subjectClassIDs classID class classDetails"
              )
              .lean()
          : [];

      const matchingByName = designationCandidates.filter(
        (subject) =>
          normalizeClassLabel(subject?.designated) === targetName &&
          subject?._id &&
          !subjectsByID.has(subject._id.toString())
      );

      if (matchingByName.length > 0) {
        const referencedClassIds = [
          ...new Set(
            matchingByName
              .map(getClassRefId)
              .filter((id) => Types.ObjectId.isValid(id))
          ),
        ];
        const existingClasses =
          referencedClassIds.length > 0
            ? await classroomModel
                .find({ _id: { $in: referencedClassIds } })
                .select("_id")
                .lean()
            : [];
        const existingClassSet = new Set(
          existingClasses.map((c: any) => String(c._id))
        );

        const existingTitleSet = new Set(
          [...subjectsByID.values()]
            .map((s: any) => normalizeClassLabel(s?.subjectTitle))
            .filter(Boolean)
        );

        const qualifyingIds: any[] = [];
        for (const subject of matchingByName) {
          const refId = getClassRefId(subject);
          const titleKey = normalizeClassLabel(subject?.subjectTitle);
          if (
            (!refId || !existingClassSet.has(refId)) &&
            (!titleKey || !existingTitleSet.has(titleKey))
          ) {
            qualifyingIds.push(subject._id);
            if (titleKey) existingTitleSet.add(titleKey);
          }
        }

        if (qualifyingIds.length > 0) {
          const hydratedOrphans: any[] = await subjectModel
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

/**
 * Merges deduplicated classroom.students with any students linked via presentClassID
 * or orphaned/drifted classAssigned in the same school, and self-heals stale links.
 */
export const mergeLinkedStudentsForClassroom = async (
  classID: string,
  schoolClasses: any,
  populateReportCard = false
) => {
  if (!schoolClasses) return;

  const rawStudentIds: string[] = [];
  const studentsByID = new Map<string, any>();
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
  const targetName = normalizeClassLabel(schoolClasses?.className);

  const ownerSchoolId = schoolClasses?.schoolIDs || schoolClasses?.school;
  const ownerSchool: any = await schoolModel
    .findOne({
      $or: [
        ...(ownerSchoolId ? [{ _id: ownerSchoolId }] : []),
        { classRooms: schoolClasses._id },
        { classRM: schoolClasses._id },
      ],
    })
    .select("_id students classRooms")
    .lean();

  const schoolClassDocs: any[] = ownerSchool
    ? await classroomModel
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

  const classMap = new Map<
    string,
    { className: string; studentSet: Set<string> }
  >();
  const activeClassNames = new Set<string>();
  for (const cls of schoolClassDocs) {
    const cname = normalizeClassLabel(cls?.className);
    if (cname) activeClassNames.add(cname);
    classMap.set(String(cls._id), {
      className: cname,
      studentSet: new Set((cls?.students || []).map((id: any) => String(id))),
    });
  }

  const existingIds = [...studentsByID.keys()].filter((id) =>
    Types.ObjectId.isValid(id)
  );
  const existingObjIds = existingIds.map((id) => new Types.ObjectId(id));

  let pidQuery: any = studentModel.find({
    ...(existingObjIds.length > 0 ? { _id: { $nin: existingObjIds } } : {}),
    presentClassID: {
      $in: [
        classID,
        ...(Types.ObjectId.isValid(classID)
          ? [new Types.ObjectId(classID)]
          : []),
      ],
    },
  });
  if (populateReportCard) {
    pidQuery = pidQuery.populate({ path: "reportCard" });
  }
  const byPresentClass: any[] = await pidQuery;

  const addedObjectIds: Types.ObjectId[] = [];
  const stalePresentClassIds: Types.ObjectId[] = [];

  for (const st of byPresentClass) {
    const idStr = String(st?._id || "");
    if (!idStr || studentsByID.has(idStr)) continue;

    const stAssigned = normalizeClassLabel(st?.classAssigned);
    if (
      stAssigned &&
      targetName &&
      stAssigned !== targetName &&
      activeClassNames.has(stAssigned)
    ) {
      // Student was assigned to another active class in this school (e.g. promoted/repeated drift)
      continue;
    }

    studentsByID.set(idStr, st);
    if (Types.ObjectId.isValid(idStr)) {
      addedObjectIds.push(new Types.ObjectId(idStr));
    }
  }

  if (ownerSchool && targetName) {
    const currentLoadedIds = [...studentsByID.keys()]
      .filter((id) => Types.ObjectId.isValid(id))
      .map((id) => new Types.ObjectId(id));

    const schoolStudentFilters: any[] = [{ schoolIDs: String(ownerSchool._id) }];
    if (Array.isArray(ownerSchool.students) && ownerSchool.students.length > 0) {
      schoolStudentFilters.push({ _id: { $in: ownerSchool.students } });
    }

    const candidates: any[] = await studentModel
      .find({
        ...(currentLoadedIds.length > 0
          ? { _id: { $nin: currentLoadedIds } }
          : {}),
        $or: schoolStudentFilters,
      })
      .select("_id classAssigned presentClassID")
      .lean();

    const orphanIds: Types.ObjectId[] = [];
    for (const candidate of candidates) {
      if (normalizeClassLabel(candidate?.classAssigned) !== targetName) continue;

      const pid = candidate?.presentClassID
        ? String(candidate.presentClassID)
        : "";
      const pidInfo = pid ? classMap.get(pid) : undefined;

      const isMissingOrDrifted =
        !pidInfo ||
        (pidInfo.className !== targetName &&
          !pidInfo.studentSet.has(String(candidate._id)));

      if (isMissingOrDrifted && Types.ObjectId.isValid(String(candidate._id))) {
        orphanIds.push(new Types.ObjectId(String(candidate._id)));
      }
    }

    if (orphanIds.length > 0) {
      let orphanQuery: any = studentModel.find({ _id: { $in: orphanIds } });
      if (populateReportCard) {
        orphanQuery = orphanQuery.populate({ path: "reportCard" });
      }
      const hydratedOrphans: any[] = await orphanQuery;
      for (const st of hydratedOrphans) {
        const idStr = String(st?._id || "");
        if (idStr && !studentsByID.has(idStr)) {
          studentsByID.set(idStr, st);
          addedObjectIds.push(new Types.ObjectId(idStr));
          stalePresentClassIds.push(new Types.ObjectId(idStr));
        }
      }
    }
  }

  const mergedStudents = [...studentsByID.values()].sort((a: any, b: any) => {
    const aTime = a?.createdAt ? new Date(a.createdAt).getTime() : 0;
    const bTime = b?.createdAt ? new Date(b.createdAt).getTime() : 0;
    return bTime - aTime;
  });

  schoolClasses.students = mergedStudents;

  const repairTasks: Promise<any>[] = [];
  if (hasDuplicates) {
    const uniqueObjectIds = mergedStudents
      .map((s: any) => s?._id)
      .filter((id: any) => id && Types.ObjectId.isValid(String(id)))
      .map((id: any) => new Types.ObjectId(String(id)));
    repairTasks.push(
      classroomModel.findByIdAndUpdate(classID, {
        $set: { students: uniqueObjectIds },
      })
    );
  } else if (addedObjectIds.length > 0) {
    repairTasks.push(
      classroomModel.findByIdAndUpdate(classID, {
        $addToSet: { students: { $each: addedObjectIds } },
      })
    );
  }

  if (stalePresentClassIds.length > 0) {
    repairTasks.push(
      studentModel.updateMany(
        { _id: { $in: stalePresentClassIds } },
        { $set: { presentClassID: String(classID) } }
      )
    );
  }

  if (repairTasks.length > 0) {
    await Promise.all(repairTasks).catch((err) => {
      console.error("Failed to repair classroom student links:", err);
    });
  }
};

export const viewClassesBySubject = async (
  req: Request,
  res: Response
): Promise<Response> => {
  try {
    const { classID } = req.params;

    const schoolClasses: any = await classroomModel.findById(classID).populate({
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

    await mergeLinkedSubjectsForClassroom(classID, schoolClasses);

    return res.status(200).json({
      message: "finding classes by Name",
      status: 200,
      data: schoolClasses,
    });
  } catch (error: any) {
    return res.status(404).json({
      message: "Error creating school class",
      status: 404,
      data: error.message,
    });
  }
};

export const viewSchoolClassesByName = async (
  req: Request,
  res: Response
): Promise<Response> => {
  try {
    const { className } = req.body;

    const schoolClasses = await classroomModel.findOne({ className }).populate({
      path: "classSubjects",
    });

    return res.status(200).json({
      message: "finding classes by Name",
      status: 200,
      data: schoolClasses,
    });
  } catch (error: any) {
    return res.status(404).json({
      message: "Error creating school class",
      status: 404,
      data: error.message,
    });
  }
};

export const viewSchoolClasses = async (
  req: Request,
  res: Response
): Promise<Response> => {
  try {
    const { schoolID } = req.params;

    const schoolClasses: any = await schoolModel.findById(schoolID).populate({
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

    const classrooms: any[] = schoolClasses.classRooms || [];
    const classroomIDs = classrooms.map((classroom) =>
      classroom._id.toString()
    );
    const referencedSubjectIDs = classrooms.flatMap((classroom) =>
      (classroom.classSubjects || []).map((subject: any) =>
        (subject._id || subject).toString()
      )
    );

    const linkedSubjects = await subjectModel.find({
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
      const subjectMap = new Map<string, any>();

      for (const subject of classroom.classSubjects || []) {
        subjectMap.set(subject._id.toString(), subject);
      }

      for (const subject of linkedSubjects) {
        const classDetails = subject.classDetails as
          | { _id?: Types.ObjectId | string }
          | undefined;
        const linkedClassIDs = [
          subject.subjectClassID?.toString(),
          subject.subjectClassIDs?.toString(),
          subject.classID?.toString(),
          subject.class?.toString(),
          classDetails?._id?.toString(),
        ];

        if (
          linkedClassIDs.includes(classroomID) ||
          referencedSubjectIDs.includes(subject._id.toString()) &&
            (classroom.classSubjects || []).some(
              (classSubject: any) =>
                (classSubject._id || classSubject).toString() ===
                subject._id.toString()
            )
        ) {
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
  } catch (error: any) {
    return res.status(404).json({
      message: "Error creating school class",
      status: 404,
      data: error.message,
    });
  }
};

export const viewOneClassRM = async (
  req: Request,
  res: Response
): Promise<Response> => {
  try {
    const { classID } = req.params;

    const schoolClasses = await classroomModel.findById(classID);

    return res.status(200).json({
      message: "School's class info found",
      status: 200,
      data: schoolClasses,
    });
  } catch (error: any) {
    return res.status(404).json({
      message: "Error creating school class info",
      status: 404,
      data: error.message,
    });
  }
};

export const viewClassRM = async (
  req: Request,
  res: Response
): Promise<Response> => {
  try {
    const { classID } = req.params;

    const schoolClasses: any = await classroomModel.findById(classID).populate({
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

    await mergeLinkedSubjectsForClassroom(classID, schoolClasses);

    return res.status(200).json({
      message: "School classes info found",
      status: 200,
      data: schoolClasses,
    });
  } catch (error: any) {
    return res.status(404).json({
      message: "Error creating school class info",
      status: 404,
      data: error.message,
    });
  }
};

export const updateSchoolClassName = async (
  req: Request,
  res: Response
): Promise<Response> => {
  try {
    const { schoolID, classID } = req.params;
    const rawClassName = req.body?.className;
    const trimmedClassName =
      typeof rawClassName === "string" ? rawClassName.trim() : "";

    if (!trimmedClassName) {
      return res.status(400).json({
        message: "class name is required",
        status: 400,
      });
    }

    const school = await schoolModel.findById(schoolID).populate({
      path: "classRooms",
    });

    if (school && school.schoolName && school.status === "school-admin") {
      const normalizedTargetName = normalizeClassLabel(trimmedClassName);
      const duplicateClass = (school.classRooms || []).some(
        (el: any) =>
          String(el?._id || el) !== String(classID) &&
          normalizeClassLabel(el?.className) === normalizedTargetName
      );

      if (duplicateClass) {
        return res.status(409).json({
          message: "duplicated class name",
          status: 409,
        });
      }

      const subjects = await classroomModel.findByIdAndUpdate(
        classID,
        {
          className: trimmedClassName,
        },
        { new: true }
      );

      for (let i of school.students) {
        let student = await studentModel.findById(i);
        if (student?.presentClassID === classID) {
          await studentModel.findByIdAndUpdate(
            i,
            { classAssigned: trimmedClassName },
            { new: true }
          );
        }
      }

      for (let i of school.staff) {
        let staff = await staffModel.findById(i);
        if (!staff) continue;

        const isPresentClassTeacher = staff?.presentClassID === classID;
        const hasClassAssigned = (staff?.classesAssigned || []).some(
          (el: any) => String(el?.classID || "") === String(classID)
        );
        const hasSubjectAssigned = (staff?.subjectAssigned || []).some(
          (el: any) => String(el?.classID || "") === String(classID)
        );

        if (isPresentClassTeacher || hasClassAssigned || hasSubjectAssigned) {
          const updatePayload: any = {};

          if (isPresentClassTeacher || hasClassAssigned) {
            const filteredClasses = (staff?.classesAssigned || []).filter(
              (el: any) => String(el?.classID || "") !== String(classID)
            );
            updatePayload.classesAssigned = [
              ...filteredClasses,
              { className: trimmedClassName, classID },
            ];
          }

          if (hasSubjectAssigned) {
            updatePayload.subjectAssigned = (staff?.subjectAssigned || []).map(
              (el: any) =>
                String(el?.classID || "") === String(classID)
                  ? {
                      ...(typeof el?.toObject === "function" ? el.toObject() : el),
                      classMeant: trimmedClassName,
                    }
                  : el
            );
          }

          await staffModel.findByIdAndUpdate(i, updatePayload, { new: true });
        }
      }

      const classSubjectIDs = (subjects as any)?.classSubjects || [];
      const subjectMatchFilters: any[] = [
        { _id: { $in: classSubjectIDs } },
        { subjectClassID: classID },
        { subjectClassIDs: classID },
        { classID: classID },
      ];
      if (Types.ObjectId.isValid(classID)) {
        subjectMatchFilters.push({ class: new Types.ObjectId(classID) });
      }
      await subjectModel.updateMany(
        { $or: subjectMatchFilters },
        {
          $set: {
            designated: trimmedClassName,
            "classDetails.className": trimmedClassName,
          },
        }
      );

      return res.status(201).json({
        message: "class name updated successfully",
        data: subjects,
        status: 201,
      });
    } else {
      return res.status(404).json({
        message: "unable to read school",
        status: 404,
      });
    }
  } catch (error) {
    return res.status(404).json({
      message: "Error creating updating class name",
      status: 404,
    });
  }
};

export const updateSchoolClassTeacher = async (
  req: Request,
  res: Response
): Promise<Response> => {
  try {
    const { schoolID, classID } = req.params;
    const classTeacherName =
      typeof req.body.classTeacherName === "string"
        ? req.body.classTeacherName.trim()
        : "";

    const school = await schoolModel.findById(schoolID);
    if (!school || !school.schoolName || school.status !== "school-admin") {
      return res.status(404).json({
        message: "Unable to find school",
        status: 404,
      });
    }

    const schoolClassroomIDs = [
      ...(school.classRooms || []),
      ...((school as any).classRM || []),
      ...((school as any).classes || []),
    ]
      .map((c: any) =>
        typeof c === "object" && c?._id ? String(c._id) : String(c)
      )
      .filter(Boolean);

    let classroom = await classroomModel.findOne({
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
      const candidate = await classroomModel.findById(classID);
      if (candidate) {
        const belongsViaTeacher = await staffModel.exists({
          schoolIDs: schoolID,
          $or: [
            { "classesAssigned.classID": String(classID) },
            ...(candidate.teacherID ? [{ _id: candidate.teacherID }] : []),
          ],
        });
        if (belongsViaTeacher) classroom = candidate;
      }
    }
    if (!classroom) {
      return res.status(404).json({
        message: "Unable to find classroom for this school",
        status: 404,
      });
    }

    const nextTeacher = classTeacherName
      ? await staffModel.findOne({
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

    const previousTeacherConditions: Record<string, unknown>[] = [
      { "classesAssigned.classID": String(classID) },
    ];
    if (classroom.teacherID) {
      previousTeacherConditions.push({ _id: classroom.teacherID });
    }

    let previousTeachers = await staffModel.find({
      schoolIDs: schoolID,
      $or: previousTeacherConditions,
    });
    if (previousTeachers.length === 0 && classroom.classTeacherName) {
      const previousTeacher = await staffModel.findOne({
        staffName: classroom.classTeacherName,
        schoolIDs: schoolID,
      });
      if (previousTeacher) previousTeachers = [previousTeacher];
    }

    for (const previousTeacher of previousTeachers) {
      const remainingClasses = (previousTeacher.classesAssigned || []).filter(
        (assignedClass: any) =>
          String(assignedClass?.classID) !== String(classID)
      );
      const teacherUpdate: Record<string, unknown> = {
        classesAssigned: remainingClasses,
      };

      if (String(previousTeacher.presentClassID) === String(classID)) {
        if (remainingClasses.length > 0) {
          teacherUpdate.presentClassID = remainingClasses[0].classID || "";
        } else {
          await staffModel.findByIdAndUpdate(previousTeacher._id, {
            $set: { classesAssigned: remainingClasses },
            $unset: { presentClassID: 1 },
          });
          continue;
        }
      }

      await staffModel.findByIdAndUpdate(previousTeacher._id, {
        $set: teacherUpdate,
      });
    }

    const updatedClassroom = await classroomModel.findByIdAndUpdate(
      classID,
      {
        classTeacherName: nextTeacher ? classTeacherName : "",
        teacherID: nextTeacher ? String(nextTeacher._id) : "",
      },
      { new: true }
    );

    if (nextTeacher) {
      const assignedClasses = (nextTeacher.classesAssigned || []).filter(
        (assignedClass: any) =>
          String(assignedClass?.classID) !== String(classID)
      );
      assignedClasses.push({
        className: classroom.className,
        classID: String(classID),
      });

      await staffModel.findByIdAndUpdate(
        nextTeacher._id,
        {
          classesAssigned: assignedClasses,
          presentClassID: String(classID),
        },
        { new: true }
      );
    }

    return res.status(201).json({
      message: nextTeacher
        ? "Class teacher updated successfully"
        : "Class teacher removed successfully",
      data: updatedClassroom,
      status: 201,
    });
  } catch (error) {
    console.error("Error updating class teacher:", error);
    return res.status(500).json({
      message: "Unable to update class teacher",
      status: 500,
    });
  }
};

export const updateSchoolClass1stFee = async (req: Request, res: Response) => {
  try {
    const { schoolID, classID } = req.params;
    const { class1stFee, class2ndFee, class3rdFee } = req.body;

    const school = await schoolModel.findById(schoolID);
    const getClass = await classroomModel.findById(classID);

    if (school && school.schoolName && school.status === "school-admin") {
      if (getClass) {
        const update = await classroomModel.findByIdAndUpdate(
          getClass._id,
          {
            class1stFee,
            class2ndFee,
            class3rdFee,
          },
          { new: true }
        );

        // After updating class fees, reflect the change on students in this class.
        // Determine which term is active on the class and set students' classTermFee accordingly.
        try {
          const term = update?.presentTerm;
          const feeForTerm =
            term === "1st Term"
              ? update?.class1stFee
              : term === "2nd Term"
              ? update?.class2ndFee
              : term === "3rd Term"
              ? update?.class3rdFee
              : null;

          if (feeForTerm !== null && feeForTerm !== undefined) {
            await studentModel.updateMany(
              { presentClassID: classID },
              { $set: { classTermFee: feeForTerm } }
            );
          }
        } catch (err: any) {
          // Log but don't fail the entire request — the class fees were updated.
          console.error(
            "Failed to update students' classTermFee:",
            err?.message || err
          );
        }

        return res.status(201).json({
          message: "class term fee updated successfully",
          data: update,
          status: 201,
        });
      } else {
        return res.status(404).json({
          message: "unable to find class",
          status: 404,
        });
      }
    } else {
      return res.status(404).json({
        message: "unable to read school",
        status: 404,
      });
    }
  } catch (error: any) {
    return res.status(404).json({
      message: "Error creating school session",
      status: 404,
      data: error.message,
    });
  }
};

export const deleteSchoolClass = async (
  req: Request,
  res: Response
): Promise<Response> => {
  try {
    const { schoolID, classID } = req.params;

    const school: any = await schoolModel.findById(schoolID);

    if (school && school.schoolName && school.status === "school-admin") {
      const deletedClass: any = await classroomModel.findByIdAndDelete(classID);

      if (deletedClass?._id) {
        school.classRooms.pull(new Types.ObjectId(deletedClass._id));
      }
      await school.save();

      if (deletedClass) {
        const deletedNameNorm = normalizeClassLabel(deletedClass.className);
        const remainingClassIds = (school.classRooms || [])
          .map((id: any) => String(id?._id || id))
          .filter((id: string) => Types.ObjectId.isValid(id) && id !== String(classID));

        const remainingClasses: any[] =
          remainingClassIds.length > 0
            ? await classroomModel.find({ _id: { $in: remainingClassIds } })
            : [];

        const survivingSibling = deletedNameNorm
          ? remainingClasses.find(
              (c: any) => normalizeClassLabel(c?.className) === deletedNameNorm
            )
          : null;

        if (survivingSibling) {
          await relinkOrphanedSubjectsForClassroom(
            school,
            survivingSibling,
            String(classID)
          );
        } else {
          // Preserve `designated` so recreating the class auto-reattaches these subjects cleanly
          await subjectModel.updateMany(
            {
              $or: [
                { subjectClassID: classID },
                { subjectClassIDs: classID },
                { classID: classID },
                { class: classID },
                { "classDetails._id": classID },
              ],
            },
            {
              $set: {
                subjectClassID: "",
                subjectClassIDs: "",
                classID: "",
              },
              $unset: {
                class: "",
                classDetails: "",
              },
            }
          );
        }
      }

      return res.status(201).json({
        message: "class deleted successfully",
        data: deletedClass,
        status: 201,
      });
    } else {
      return res.status(404).json({
        message: "unable to read school",
        status: 404,
      });
    }
  } catch (error) {
    return res.status(404).json({
      message: "Error creating school session",
      status: 404,
    });
  }
};

export const viewClassTopStudent = async (
  req: Request,
  res: Response
): Promise<Response> => {
  try {
    const { classID } = req.params;

    const schoolClasses = await classroomModel.findById(classID).populate({
      path: "students",
      options: {
        sort: {
          createdAt: -1,
        },
      },
    });

    if (schoolClasses) {
      await mergeLinkedStudentsForClassroom(classID, schoolClasses);
    }

    const rate = lodash.orderBy(
      schoolClasses?.students,
      ["totalPerformance"],
      ["desc"]
    );

    return res.status(200).json({
      message: "finding class students top performance!",
      status: 200,
      data: rate,
    });
  } catch (error: any) {
    return res.status(404).json({
      message: "Error creating school class",
      status: 404,
      data: error.message,
    });
  }
};

export const studentOfWeek = async (
  req: Request,
  res: Response
): Promise<Response> => {
  try {
    const { teacherID } = req.params;
    const { studentName, remark } = req.body;

    const teacher = await staffModel.findById(teacherID);

    const classRM = await classroomModel
      .findById(teacher?.presentClassID)
      .populate({
        path: "students",
      });

    const getStudent: any = classRM?.students.find((el: any) => {
      return (
        `${el.studentFirstName}` === studentName.trim().split(" ")[0] &&
        `${el.studentLastName}` === studentName.trim().split(" ")[1]
      );
    });

    const studentData = await studentModel.findById(getStudent?._id);

    if (teacher?.status === "school-teacher" && classRM && studentData) {
      const week = await classroomModel.findByIdAndUpdate(
        classRM?._id,
        {
          weekStudent: {
            student: studentData,
            remark,
          },
        },
        { new: true }
      );

      return res.status(201).json({
        message: "student of the week awarded",
        status: 201,
        data: week,
      });
    } else {
      return res.status(404).json({
        message: "student 2nd fees not found",
        status: 404,
      });
    }
  } catch (error) {
    return res.status(404).json({
      message: "Error creating school students",
      status: 404,
    });
  }
};

export const setTopStudents = async (
  req: Request,
  res: Response
): Promise<Response> => {
  try {
    const { teacherID } = req.params;
    const { topStudents } = req.body;

    const teacher = await staffModel.findById(teacherID);

    const classRM = await classroomModel.findById(teacher?.presentClassID);

    if (teacher?.status === "school-teacher" && classRM) {
      const updatedClass = await classroomModel.findByIdAndUpdate(
        classRM?._id,
        {
          topStudents,
        },
        { new: true }
      );

      return res.status(201).json({
        message: "top students set successfully",
        status: 201,
        data: updatedClass,
      });
    } else {
      return res.status(404).json({
        message: "teacher or class not found",
        status: 404,
      });
    }
  } catch (error) {
    return res.status(404).json({
      message: "Error setting top students",
      status: 404,
    });
  }
};

/**
 * GET /view-class-positions/:classID?source=historical|report|mid&term=&session=
 * source defaults to 'historical'.
 * Computes positions for students in a class based on chosen source's total points.
 */
export const viewClassPositions = async (
  req: Request,
  res: Response
): Promise<Response> => {
  try {
    const { classID } = req.params;
    // Always use report card (cardReportModel) for ranking.
    const { term, session } = req.query as any;

    // populate students and their reportCard entries so we can inspect per-student reports
    const classDoc = await classroomModel.findById(classID).populate({
      path: "students",
      populate: { path: "reportCard" },
    });

    if (!classDoc) {
      return res.status(404).json({ message: "Class not found", status: 404 });
    }

    await mergeLinkedStudentsForClassroom(classID, classDoc, true);

    const students: any[] = classDoc.students || [];

    // Helper to get numeric score for a student using report cards only.
    const getScoreForStudent = async (student: any): Promise<number> => {
      try {
        // Prefer using populated student.reportCard if available
        const reports = Array.isArray(student?.reportCard)
          ? student.reportCard
          : [];

        // filter candidate reports by class, term (classInfo), and session when provided
        const candidates = reports.filter((r: any) => {
          if (!r) return false;
          // r may be an ObjectId if not populated
          if (typeof r === "string" || r instanceof Types.ObjectId)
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
        let chosen: any = null;
        if (candidates.length > 0) {
          chosen = candidates.sort((a: any, b: any) => {
            const ta = a?.createdAt ? new Date(a.createdAt).getTime() : 0;
            const tb = b?.createdAt ? new Date(b.createdAt).getTime() : 0;
            return tb - ta;
          })[0];
        } else {
          // fallback to querying report collection directly (in case student's reportCard wasn't populated)
          const q: any = { student: student._id };
          if (classID) q.classes = classID;
          if (term) q.classInfo = term;
          if (session) q.session = session;
          chosen = await cardReportModel.findOne(q).sort({ createdAt: -1 });
        }

        if (!chosen) return 0;

        // If points already set on the report, use it
        if (typeof chosen.points === "number" && chosen.points > 0) {
          return chosen.points;
        }

        // Otherwise try to compute from result array (per-subject points)
        if (Array.isArray(chosen.result) && chosen.result.length > 0) {
          const total = chosen.result.reduce(
            (sum: number, r: any) => sum + (r.points || 0),
            0
          );
          const avg = total / chosen.result.length;
          return Number.isFinite(avg) ? parseFloat(avg.toFixed(2)) : 0;
        }

        // last fallback
        return 0;
      } catch (e) {
        return 0;
      }
    };

    // Build array of { student, score }
    const scored: Array<{ student: any; score: number }> = [];

    console.log("ed: ", students);

    for (const s of students) {
      // if historical/report/mid not present, fallback to student's totalPerformance
      const scoreFromModel = await getScoreForStudent(s);
      const fallback =
        typeof s.totalPerformance === "number" ? s.totalPerformance : 0;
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
      } else {
        if (ranked[i].score === ranked[i - 1].score) {
          ranked[i].position = ranked[i - 1].position;
        } else {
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
  } catch (error: any) {
    return res.status(500).json({
      message: "Error computing positions",
      error: error.message,
      status: 500,
    });
  }
};
