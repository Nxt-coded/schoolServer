import { Request, Response } from "express";
import examinationModel from "../model/examinationModel";
import lodash from "lodash";
import classroomModel from "../model/classroomModel";
import subjectModel from "../model/subjectModel";
import staffModel from "../model/staffModel";
import schoolModel from "../model/schoolModel";
import csv from "csvtojson";
import mammoth from "mammoth";
import cheerio from "cheerio";

import path from "node:path";
import fs from "node:fs";
import { uploadDataUri } from "../utils/streamifier";
import { Types } from "mongoose";
import { saveQuestionsToBank } from "./questionBankController";
import { normalizeQuestionAnswers } from "../utils/quizParsingUtils";

const normalize = (val: string) =>
  (val || "")
    .trim()
    .toLowerCase()
    .replace(/\bfirst\b/g, "1st")
    .replace(/\bsecond\b/g, "2nd")
    .replace(/\bthird\b/g, "3rd")
    .replace(/\s+/g, " ");

export const createSubjectExam = async (
  req: any,
  res: Response
): Promise<Response> => {
  try {
    const { classID, subjectID } = req.params;
    const { theory, instruction, duration, mark, randomize } = req.body;
    let filePath = path.join(require("os").tmpdir(), "examination");

    const classRoom = await classroomModel.findById(classID);
    const checkForSubject = await subjectModel.findById(subjectID);

    // teacher assigned to the class
    const findTeacher = await staffModel.findById(classRoom?.teacherID);

    // teacher assigned specifically to the subject (teacherID stored on subject)
    const findSubjectTeacher = await staffModel.findById(
      checkForSubject?.teacherID
    );

    // Get school info for session/term
    const schoolId = classRoom?.school || classRoom?.schoolIDs || findTeacher?.schoolIDs;
    const school = await schoolModel.findById(schoolId);

    const presentTerm = classRoom?.presentTerm || school?.presentTerm;
    const presentSession = school?.presentSession;

    // const { secure_url, public_id }: any = await streamUpload(req);

    const uploadedPath = req?.file?.path;
    if (!uploadedPath) {
      return res.status(400).json({
        message: "No upload file provided",
        status: 400,
      });
    }

    const originalName = req?.file?.originalname || uploadedPath;
    const ext = path.extname(originalName).toLowerCase();

    let value: any[] = [];

    // helper to extract URLs from string
    const extractUrlsFromText = (text: string): string[] => {
      // Match both http(s) and data URIs
      const urlRegex = /(https?:\/\/[^\s\)\]]+|data:[^\s\)\]]+)/g;
      const matches = Array.from((text || "").matchAll(urlRegex));
      return matches.map((m: any) => m[0]);
    };

    // Attempts to trim trailing garbage after common image extensions
    const sanitizeUrl = (url: string): string => {
      if (!url || typeof url !== "string") return url;
      const extRegex =
        /(\.(?:png|jpe?g|gif|webp|svg|bmp|pdf|txt))(?:[?#][^\s\)\]]*)?/i;
      const match = url.match(extRegex);
      if (!match || match.index === undefined) return url;
      const endIndex = match.index + match[0].length;
      return url.slice(0, endIndex);
    };

    if (ext === ".doc" || ext === ".docx") {
      // Convert Word docx to HTML to preserve images and markup
      const result = await mammoth.convertToHtml(
        { path: uploadedPath },
        { includeEmbeddedStyleMap: true }
      );
      const html = result.value || "";
      const $ = cheerio.load(html);

      // split by paragraphs and headings to get question blocks
      const blocks: string[] = [];
      const elems: any[] = $("p, h1, h2, h3, li").toArray();
      for (const el of elems as any[]) {
        const text = $(el as any).text().trim();
        if (text) {
          // Virtual Splitter for merged paragraphs
          let splitText = text;
          splitText = splitText.replace(/(\S)\s*([A-D][\.\)]\s+)/g, "$1\n$2");
          splitText = splitText.replace(/(\S)\s*([A-D][\.\)]\s+)/g, "$1\n$2");
          splitText = splitText.replace(/([a-zA-Z!?."'>\)])\s+(\b\d+[\.\)]\s+)/g, "$1\n$2");
          splitText = splitText.replace(/(\S)\s*(Answer:\s*)/gi, "$1\n$2");
          splitText = splitText.replace(/(\S)\s*(Explanation:\s*)/gi, "$1\n$2");

          const subBlocks = splitText
            .split("\n")
            .map((b: any) => b.trim())
            .filter(Boolean);
          blocks.push(...subBlocks);
        }
      }

      // collect images mapped by their surrounding block index
      const imagesByIndex: Record<number, string[]> = {};
      const imgs: any[] = $("img").toArray();
      for (const imgEl of imgs as any[]) {
        const src = $(imgEl as any).attr("src");
        if (!src) continue;
        const parent = $(imgEl as any).closest("p, li, h1, h2, h3")[0] as any;
        let idx = -1;
        if (parent) {
          const parentText = $(parent).text().trim();
          idx = blocks.findIndex((b) => b.includes(parentText));
        }
        const key = idx >= 0 ? idx : blocks.length;
        imagesByIndex[key] = imagesByIndex[key] || [];
        imagesByIndex[key].push(src);
      }

      // If images are data URIs (embedded), upload them to Cloudinary so they
      // are visible and performant for students. Replace data URIs with hosted URLs.
      for (const k of Object.keys(imagesByIndex)) {
        const arr = imagesByIndex[Number(k)];
        const uploadedUrls: string[] = [];
        for (const src of arr) {
          try {
            if (typeof src === "string" && src.startsWith("data:")) {
              const uploadRes: any = await uploadDataUri(src, "exams");
              if (uploadRes && uploadRes.secure_url) {
                uploadedUrls.push(sanitizeUrl(uploadRes.secure_url));
              }
            } else if (typeof src === "string") {
              uploadedUrls.push(sanitizeUrl(src));
            }
          } catch (err) {
            uploadedUrls.push(sanitizeUrl(src));
          }
        }
        imagesByIndex[Number(k)] = uploadedUrls;
      }

      let questionData: any = {};
      let options: string[] = [];

      const BRACKET_URL_REGEX = /\[(https?:\/\/[^\]]+|data:[^\]]+)\]/;
      for (let idx = 0; idx < blocks.length; idx++) {
        let line = blocks[idx];
        if (/^\d+[\.\)]/.test(line)) {
          // Save previous question
          if (Object.keys(questionData).length) {
            questionData.options = options;
            if (imagesByIndex[idx - 1])
              questionData.images = imagesByIndex[idx - 1].map((u: string) =>
                sanitizeUrl(String(u))
              );
            value.push(questionData);
            questionData = {};
            options = [];
          }
          const match = line.match(BRACKET_URL_REGEX);
          let url = match ? match[1].trim() : null;
          if (!url) {
            const extracted = extractUrlsFromText(line);
            if (extracted.length) url = sanitizeUrl(extracted[0]);
          }
          line = line.replace(BRACKET_URL_REGEX, "").trim();
          questionData = { question: line };
          if (url) {
            url = sanitizeUrl(url);
            questionData.images = [url];
            questionData.url = url;
          }
        } else if (/^[A-D][\.\)]/.test(line)) {
          options.push(line.replace(/^[A-D][\.\)]/, "").trim());
        } else if (line.startsWith("Answer:")) {
          questionData.answer = line.replace("Answer:", "").trim();
        } else if (line.startsWith("Explanation:")) {
          questionData.explanation = line.replace("Explanation:", "").trim();
        } else {
          // append to question if no options yet
          if (questionData && !questionData.options) {
            const match = line.match(BRACKET_URL_REGEX);
            let url = match ? match[1].trim() : null;
            if (!url) {
              const extracted = extractUrlsFromText(line);
              if (extracted.length) url = sanitizeUrl(extracted[0]);
            }
            line = line.replace(BRACKET_URL_REGEX, "").trim();
            questionData.question = `${questionData.question} ${line}`.trim();
            if (url) {
              url = sanitizeUrl(url);
              if (!questionData.images) questionData.images = [];
              questionData.images.push(url);
              if (!questionData.url) questionData.url = url;
            }
          }
        }
      }

      if (Object.keys(questionData).length) {
        questionData.options = options;
        const lastIdx = blocks.length - 1;
        if (imagesByIndex[lastIdx])
          questionData.images = imagesByIndex[lastIdx].map((u: string) =>
            sanitizeUrl(String(u))
          );
        if (
          !questionData.url &&
          Array.isArray(questionData.images) &&
          questionData.images.length
        )
          questionData.url = questionData.images[0];
        value.push(questionData);
      }
    } else {
      // treat as CSV
      const data = await csv().fromFile(uploadedPath);
      for (const i of data as any[]) {
        const opts = i.options ? i.options.split(";;") : [];
        const possibleUrl =
          i.url || i.image || i.imageUrl || i.Image || i.URL || i.Url;
        let images = possibleUrl
          ? typeof possibleUrl === "string"
            ? [possibleUrl]
            : possibleUrl
          : [];
        images = images.map((u: any) => sanitizeUrl(String(u)));
        const read = {
          question:
            i.Question ||
            i.question ||
            i.questionText ||
            i.questionTitle ||
            i.question,
          images,
          url: images && images.length ? images[0] : undefined,
          options: opts,
          answer: i.Answer || i.answer,
          explanation: i.Explanation || i.explanation,
        };
        value.push(read);
      }
    }

    value = normalizeQuestionAnswers(value);
    let term = lodash.find(value, { term: school?.presentTerm });
    let session = lodash.find(value, { session: school?.presentSession });

    const deleteFilesInFolder = (folderPath: any) => {
      if (fs.existsSync(folderPath)) {
        const files = fs.readdirSync(folderPath);

        files.forEach((file) => {
          const filePath = path.join(folderPath, file);
          fs.unlinkSync(filePath);
        });

        console.log(
          `All files in the folder '${folderPath}' have been deleted.`
        );
      } else {
        console.log(`The folder '${folderPath}' does not exist.`);
      }
    };

    // checkForSubject;
    if (checkForSubject) {
      // if (term && session) {
      //   const quizes = await quizModel.findByIdAndUpdate(
      //     term?._id,
      //     {
      //       quiz: {
      //         instruction: { duration, mark, instruction },
      //         question: value,
      //       },
      //       totalQuestions: value?.length,
      //       startExam: false,
      //     },
      //     { new: true }
      //   );

      //   let filePath = path.join(__dirname, "uploads");

      //   const deleteFilesInFolder = (folderPath: any) => {
      //     if (fs.existsSync(folderPath)) {
      //       const files = fs.readdirSync(folderPath);

      //       files.forEach((file) => {
      //         const filePath = path.join(folderPath, file);
      //         fs.unlinkSync(filePath);
      //       });

      //       console.log(
      //         `All files in the folder '${folderPath}' have been deleted.`
      //       );
      //     } else {
      //       console.log(`The folder '${folderPath}' does not exist.`);
      //     }
      //   };

      //   deleteFilesInFolder(filePath);

      //   return res.status(201).json({
      //     message: "update exam entry successfully",
      //     data: quizes,
      //     status: 201,
      //   });
      // } else {
      //   const quizes = await quizModel.create({
      //     subjectTitle: checkForSubject?.subjectTitle,
      //     subjectID: checkForSubject?._id,
      //     session: school?.presentSession,
      //     term: school?.presentTerm,
      //     quiz: {
      //       instruction: { duration, mark, instruction },
      //       question: value,
      //     },
      //     totalQuestions: value?.length,
      //     status: "examination",
      //     startExam: false,
      //   });

      //   checkForSubject?.quiz.push(new Types.ObjectId(quizes._id));

      //   checkForSubject?.performance?.push(new Types.ObjectId(quizes._id));

      //   checkForSubject?.save();

      //   findTeacher?.quiz.push(new Types.ObjectId(quizes._id));
      //   findTeacher?.save();

      //   findSubjectTeacher?.quiz.push(new Types.ObjectId(quizes._id));
      //   findSubjectTeacher?.save();

      //   let filePath = path.join(__dirname, "uploads");

      //   const deleteFilesInFolder = (folderPath: any) => {
      //     if (fs.existsSync(folderPath)) {
      //       const files = fs.readdirSync(folderPath);

      //       files.forEach((file) => {
      //         const filePath = path.join(folderPath, file);
      //         fs.unlinkSync(filePath);
      //       });

      //       console.log(
      //         `All files in the folder '${folderPath}' have been deleted.`
      //       );
      //     } else {
      //       console.log(`The folder '${folderPath}' does not exist.`);
      //     }
      //   };

      //   return res.status(201).json({
      //     message: "exam entry successfully",
      //     // data: quizes,
      //     status: 201,
      //   });
      // }

      // await examinationModel.deleteMany();

      const quizes = await examinationModel.create({
        subjectTitle: checkForSubject?.subjectTitle,
        subjectID: checkForSubject?._id,
        subject: checkForSubject?._id, // Set ObjectId ref
        session: presentSession,
        term: presentTerm,
        quiz: {
          instruction: { duration, mark, instruction },
          question: value,
          theory,
        },
        totalQuestions: value?.length,
        status: "examination",
        startExam: false,
        randomize: randomize !== undefined ? randomize : true,
      });

      await saveQuestionsToBank(
        String(schoolId),
        checkForSubject._id,
        quizes._id,
        String((req as any).session?.isSchoolID || findSubjectTeacher?._id || findTeacher?._id || schoolId),
        "examination",
        value,
        theory
      );

      checkForSubject?.examination.push(new Types.ObjectId(quizes._id));

      checkForSubject?.performance?.push(new Types.ObjectId(quizes._id));

      checkForSubject?.save();

      findTeacher?.examination.push(new Types.ObjectId(quizes._id));
      findTeacher?.save();

      findSubjectTeacher?.examination.push(new Types.ObjectId(quizes._id));
      findSubjectTeacher?.save();

      const x = setTimeout(async () => {
        await deleteFilesInFolder(filePath);
        clearTimeout(x);
      }, 15000);

      return res.status(201).json({
        message: "exam entry successfully",
        data: quizes,
        exam: checkForSubject?.examination,
        status: 201,
      });
    } else {
      return res.status(404).json({
        message: "Subject doesn't exist for this class",
        status: 404,
      });
    }
  } catch (error: any) {
    return res.status(404).json({
      message: "Error creating class subject quiz",
      status: 404,
      error: error,
      data: error?.message,
    });
  }
};

export const readSubjectExamination = async (
  req: any,
  res: Response
): Promise<Response> => {
  try {
    const { subjectID } = req.params;

    const subject = await subjectModel.findById(subjectID).populate({
      path: "examination",
      options: {
        sort: {
          createdAt: -1,
        },
      },
    });

    // Determine the current term and session for this subject's class
    let presentTerm = "";
    let presentSession = "";
    let classroom: any;
    const effectiveClassID =
      subject?.subjectClassID || subject?.subjectClassIDs || subject?.classID;

    if (effectiveClassID) {
      classroom = await classroomModel.findById(effectiveClassID);
    }
    if (!classroom && subject?.designated) {
      classroom = await classroomModel.findOne({
        className: subject.designated,
        ...(subject.school ? { school: subject.school } : {}),
      });
    }
    if (!classroom) {
      classroom = await classroomModel.findOne({ classSubjects: subjectID });
    }

    if (classroom) {
      presentTerm = normalize(classroom?.presentTerm || "");
    }

    let school: any = null;
    const schoolId =
      classroom?.school ||
      classroom?.schoolIDs ||
      subject?.school ||
      (subject as any)?.schoolIDs;

    if (schoolId) {
      school = await schoolModel.findById(schoolId);
    }
    if (!school && classroom?.teacherID) {
      const teacher = await staffModel.findById(classroom.teacherID);
      if (teacher?.schoolIDs || teacher?.school) {
        school = await schoolModel.findById(teacher.schoolIDs || teacher.school);
      }
    }
    if (!school && subject?.teacherID) {
      const teacher = await staffModel.findById(subject.teacherID);
      if (teacher?.schoolIDs || teacher?.school) {
        school = await schoolModel.findById(teacher.schoolIDs || teacher.school);
      }
    }
    if (!school && (subject?.schoolName || classroom?.schoolName)) {
      school = await schoolModel.findOne({
        schoolName: subject?.schoolName || classroom?.schoolName,
      });
    }
    if (!school && classroom?._id) {
      school = await schoolModel.findOne({
        $or: [
          { classRooms: classroom._id },
          { classRM: classroom._id },
          { classes: classroom._id },
        ],
      });
    }

    if (school) {
      if (!presentSession) {
        presentSession = normalize(school?.presentSession || "");
      }
      if (!presentTerm) {
        presentTerm = normalize(school?.presentTerm || "");
      }
    }

    const allExams: any[] = lodash.filter(subject?.examination, {
      status: "examination",
    });

    const matchesCurrentTerm = (e: any) =>
      !presentTerm || normalize(e?.term || "") === presentTerm;
    const matchesCurrentSession = (e: any) =>
      !presentSession ||
      !e?.session ||
      normalize(e?.session || "") === presentSession;

    // First try to match both term and session
    let currentPeriodExams = allExams.filter(
      (e: any) => matchesCurrentTerm(e) && matchesCurrentSession(e)
    );

    // If no match with session, but term matches, fallback to matching term
    if (currentPeriodExams.length === 0 && presentTerm) {
      currentPeriodExams = allExams.filter((e: any) => matchesCurrentTerm(e));
    }

    // If still no match and allExams has items, fallback to all exams
    if (currentPeriodExams.length === 0 && allExams.length > 0) {
      currentPeriodExams = allExams;
    }

    const exam: any =
      currentPeriodExams.find((e: any) => e?.startExam === true) ||
      currentPeriodExams[0];

    return res.status(201).json({
      message: "subject exam read successfully",
      exam,
      status: 201,
    });
  } catch (error) {
    return res.status(404).json({
      message: "Error reading subject exam",
      status: 404,
    });
  }
};

export const randomizeSubjectExamination = async (
  req: any,
  res: Response
): Promise<Response> => {
  try {
    const { examID } = req.params;
    const { started } = req.body;

    const subject = await examinationModel.findByIdAndUpdate(
      examID,
      {
        randomize: started,
      },
      { new: true }
    );

    return res.status(201).json({
      message: "start randomize subject exam read successfully",
      data: subject,
      status: 201,
    });
  } catch (error) {
    return res.status(404).json({
      message: "Error reading subject exam",
      status: 404,
    });
  }
};

export const startSubjectExamination = async (
  req: any,
  res: Response
): Promise<Response> => {
  try {
    const { examID } = req.params;
    const { started } = req.body;

    const subject = await examinationModel.findByIdAndUpdate(
      examID,
      {
        startExam: started,
      },
      { new: true }
    );

    return res.status(201).json({
      message: "start subject exam read successfully",
      data: subject,
      status: 201,
    });
  } catch (error) {
    return res.status(404).json({
      message: "Error reading subject exam",
      status: 404,
    });
  }
};

export const readExamination = async (
  req: any,
  res: Response
): Promise<Response> => {
  try {
    const { examID } = req.params;

    const quiz: any = await examinationModel.findById(examID);

    return res.status(201).json({
      message: "subject quiz read successfully",
      data: quiz,
      status: 201,
    });
  } catch (error: any) {
    return res.status(404).json({
      message: "Error creating subject quiz",
      data: error.message,
      status: 404,
    });
  }
};

export const deleteExamination = async (
  req: any,
  res: Response
): Promise<Response> => {
  try {
    const { examID, subjectID } = req.params;

    const quizSubject: any = await subjectModel.findById(subjectID);

    const quizTeacher: any = await staffModel.findById(quizSubject?.teacherID);

    const quiz: any = await examinationModel.findByIdAndDelete(examID);

    quizSubject.pull(new Types.ObjectId(examID));
    quizSubject.save();
    quizTeacher.pull(new Types.ObjectId(examID));
    quizTeacher.save();

    return res.status(201).json({
      message: "subject mid Test read successfully",
      // data: quiz,
      status: 201,
    });
  } catch (error: any) {
    return res.status(404).json({
      message: "Error creating subject mid Test",
      data: error.message,
      status: 404,
    });
  }
};

export const updateSubjectExam = async (
  req: any,
  res: Response
): Promise<Response> => {
  try {
    const { examID } = req.params;
    const { mark, duration, dept } = req.body;

    const midTest: any = await examinationModel.findByIdAndUpdate(examID);

    const subject = await examinationModel.findByIdAndUpdate(
      examID,
      {
        quiz: {
          instruction: { duration, mark, dept },
          question: midTest?.quiz?.question,
          theory: midTest?.quiz?.theory,
        },
      },
      { new: true }
    );

    return res.status(201).json({
      message: "start subject mid test read successfully",
      data: subject,
      status: 201,
    });
  } catch (error) {
    return res.status(404).json({
      message: "Error reading subject mid test",
      status: 404,
    });
  }
};
