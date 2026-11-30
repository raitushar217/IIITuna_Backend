import fs from 'fs';
import path from 'path';
import bcrypt from 'bcryptjs';
import { In } from 'typeorm';
import { AppDataSource } from '@/config/db';
import {
  Student,
  Teacher,
  Subject,
  TeachingAssignment,
  StudentClassRegistration,
  User,
  ProctoringIncident,
  SpecializationBranch,
  Section,
} from '@/entities/User';
import { GradeCard } from '@/entities/GradeCard';
import { Assignment, AssignmentSubmission } from '@/entities/Assignment';
import { Quiz } from '@/entities/Quiz';
import { AttendanceSession } from '@/entities/Attendance';
import { HttpError } from '@/utils/httpError';

export async function getAdminStats() {
  const studentRepo = AppDataSource.getRepository(Student);
  const teacherRepo = AppDataSource.getRepository(Teacher);
  const subjectRepo = AppDataSource.getRepository(Subject);
  const assignmentRepo = AppDataSource.getRepository(Assignment);
  const submissionRepo = AppDataSource.getRepository(AssignmentSubmission);
  const quizRepo = AppDataSource.getRepository(Quiz);
  const attendanceRepo = AppDataSource.getRepository(AttendanceSession);
  const incidentRepo = AppDataSource.getRepository(ProctoringIncident);

  const [
    totalStudents,
    totalTeachers,
    totalCourses,
    totalAssignments,
    totalSubmissions,
    totalQuizzes,
    attendanceSessions,
    flaggedIncidents,
  ] = await Promise.all([
    studentRepo.count(),
    teacherRepo.count(),
    subjectRepo.count(),
    assignmentRepo.count(),
    submissionRepo.count(),
    quizRepo.count(),
    attendanceRepo.find(),
    incidentRepo.count({ where: { status: 'flagged' } }),
  ]);

  let totalRecords = 0;
  let totalPresent = 0;
  for (const s of attendanceSessions) {
    totalRecords += s.total_students;
    totalPresent += s.present_count;
  }
  const avgAttendance = totalRecords > 0 ? Math.round((totalPresent / totalRecords) * 100) : 85;

  return {
    institute: 'Indian Institute of Information Technology Una',
    total_students: totalStudents,
    total_teachers: totalTeachers,
    total_courses: totalCourses,
    total_assignments: totalAssignments,
    total_submissions: totalSubmissions,
    total_quizzes: totalQuizzes,
    average_attendance_percentage: avgAttendance,
    flagged_proctoring_incidents: flaggedIncidents,
    active_academic_year: '2026-2027',
  };
}

export async function getCurriculum(branchCode?: string, semester?: number) {
  const subRepo = AppDataSource.getRepository(Subject);
  const regRepo = AppDataSource.getRepository(StudentClassRegistration);
  const whereClause: any = {};
  if (semester) whereClause.semester = semester;

  const subjects = await subRepo.find({
    where: whereClause,
    relations: { specialization_branch: true },
    order: { semester: 'ASC', subject_code: 'ASC' },
  });

  const filtered = branchCode
    ? subjects.filter(
        (s) =>
          !s.specialization_branch ||
          s.specialization_branch.specialization_branch_code === branchCode ||
          s.course_type === 'open_elective'
      )
    : subjects;

  const regMap = new Map<string, number>();
  try {
    const regCounts = await regRepo
      .createQueryBuilder('reg')
      .innerJoin('reg.teaching_assignment', 'ta')
      .innerJoin('ta.subject', 'sub')
      .select('sub.subject_code', 'subject_code')
      .addSelect('COUNT(DISTINCT reg.student)', 'enrolled_count')
      .groupBy('sub.subject_code')
      .getRawMany();

    for (const r of regCounts) {
      regMap.set(r.subject_code, parseInt(r.enrolled_count, 10) || 0);
    }
  } catch (err) {
    console.error('Error fetching course enrollments:', err);
  }

  const taRepo = AppDataSource.getRepository(TeachingAssignment);
  const taMap = new Map<string, { teacher_id: string; teacher_name: string; assignment_id: number }>();
  try {
    const tas = await taRepo.find({
      relations: { teacher: true, subject: true },
    });
    for (const t of tas) {
      if (t.subject?.subject_code && t.teacher) {
        taMap.set(t.subject.subject_code, {
          teacher_id: t.teacher.user_id,
          teacher_name: `${t.teacher.first_name} ${t.teacher.last_name}`,
          assignment_id: t.id,
        });
      }
    }
  } catch (err) {
    console.error('Error fetching teaching assignments:', err);
  }

  const grouped: Record<number, any[]> = {};
  for (let sem = 1; sem <= 8; sem++) {
    grouped[sem] = [];
  }

  for (const sub of filtered) {
    const sem = sub.semester || 1;
    if (!grouped[sem]) grouped[sem] = [];
    const taInfo = taMap.get(sub.subject_code);
    grouped[sem].push({
      subject_code: sub.subject_code,
      subject_name: sub.subject_name,
      credits: sub.credits,
      branch: sub.specialization_branch?.specialization_branch_code ?? 'Common',
      course_type: sub.course_type,
      stream_name: sub.stream_name,
      prerequisite: sub.prerequisite_course_code,
      enrolled_count: regMap.get(sub.subject_code) || 0,
      teacher_id: taInfo?.teacher_id ?? null,
      teacher_name: taInfo?.teacher_name ?? null,
      assignment_id: taInfo?.assignment_id ?? null,
      is_assigned: !!taInfo,
    });
  }

  return grouped;
}

function determineStudentGrade(cards: GradeCard[]): string {
  if (!cards || cards.length === 0) {
    return 'Updating';
  }

  // Filter for valid published cards with a non-updating grade
  const publishedCards = cards.filter(
    (c) => c.is_published && c.grade && c.grade.trim().toLowerCase() !== 'updating'
  );

  if (publishedCards.length === 0) {
    return 'Updating';
  }

  // If there's 1 card or all cards have the same grade
  const uniqueGrades = Array.from(new Set(publishedCards.map((c) => c.grade.trim())));
  if (uniqueGrades.length === 1) {
    return uniqueGrades[0];
  }

  // If there are multiple published grades across subjects, compute weighted percentage
  const totalMax = publishedCards.reduce((sum, c) => sum + (c.total_max || 100), 0);
  const totalObtained = publishedCards.reduce((sum, c) => sum + (c.total_obtained || 0), 0);
  const pct = totalMax > 0 ? (totalObtained / totalMax) * 100 : 0;
  if (pct >= 90) return 'A+';
  if (pct >= 80) return 'A';
  if (pct >= 70) return 'B+';
  if (pct >= 60) return 'B';
  if (pct >= 50) return 'C';
  return 'F';
}

export async function getStudentsList(query: {
  branch?: string;
  semester?: number;
  stream?: string;
  search?: string;
  limit?: number;
  page?: number;
}) {
  const studentRepo = AppDataSource.getRepository(Student);
  const gradeCardRepo = AppDataSource.getRepository(GradeCard);

  const qb = studentRepo
    .createQueryBuilder('student')
    .leftJoinAndSelect('student.user', 'user')
    .leftJoinAndSelect('student.section', 'section')
    .leftJoinAndSelect('section.specialization_branch', 'branch');

  if (query.semester) {
    qb.andWhere('student.current_semester = :sem', { sem: query.semester });
  }

  if (query.stream) {
    qb.andWhere('student.enrolled_stream = :stream', { stream: query.stream });
  }

  if (query.branch) {
    qb.andWhere('branch.specialization_branch_code = :bCode', { bCode: query.branch });
  }

  if (query.search) {
    qb.andWhere(
      '(student.user_id ILIKE :s OR student.first_name ILIKE :s OR student.last_name ILIKE :s)',
      { s: `%${query.search}%` }
    );
  }

  const limit = query.limit ?? 50;
  const page = query.page ?? 1;
  const offset = (page - 1) * limit;

  qb.skip(offset).take(limit).orderBy('student.user_id', 'ASC');

  const [students, total] = await qb.getManyAndCount();

  const studentIds = students.map((s) => s.user_id);
  const gradeCards =
    studentIds.length > 0
      ? await gradeCardRepo.find({
          where: { student_id: In(studentIds) },
        })
      : [];

  return {
    total,
    page,
    limit,
    students: students.map((s) => {
      const studentCards = gradeCards.filter((c) => c.student_id === s.user_id);
      const studentGrade = determineStudentGrade(studentCards);

      return {
        roll_number: s.user_id,
        name: `${s.first_name} ${s.last_name}`,
        batch: s.batch,
        semester: s.current_semester,
        branch: s.section?.specialization_branch?.specialization_branch_code ?? 'CSE',
        section: s.section?.section_code ?? 'CS-A',
        stream: s.enrolled_stream ?? (s.current_semester >= 5 ? 'Pending Selection' : 'Core (N/A)'),
        grade: studentGrade,
        cgpa: s.cgpa ?? 8.0,
        is_active: s.user?.is_active ?? true,
      };
    }),
  };
}

export async function getTeachersList() {
  const teacherRepo = AppDataSource.getRepository(Teacher);
  const taRepo = AppDataSource.getRepository(TeachingAssignment);

  const teachers = await teacherRepo.find({
    relations: { user: true },
    order: { user_id: 'ASC' },
  });

  const tas = await taRepo.find({
    relations: { teacher: true, subject: true, section: true },
  });

  return teachers.map((t) => {
    const myClasses = tas.filter((ta) => ta.teacher.user_id === t.user_id);
    return {
      teacher_id: t.user_id,
      name: `${t.first_name} ${t.last_name}`,
      department: t.department,
      allocated_classes_count: myClasses.length,
      classes: myClasses.map((ta) => ({
        subject_code: ta.subject.subject_code,
        subject_name: ta.subject.subject_name,
        semester: ta.semester,
        section: ta.section?.section_code,
      })),
    };
  });
}

const OVERRIDES_FILE = path.resolve(process.cwd(), 'uploads/debar_overrides.json');

function getDebarOverridesMap(): Record<string, { student_id: string; reason: string; approved_by: string; approved_at: string }> {
  try {
    if (fs.existsSync(OVERRIDES_FILE)) {
      return JSON.parse(fs.readFileSync(OVERRIDES_FILE, 'utf-8'));
    }
  } catch {
    // fallback
  }
  return {};
}

function saveDebarOverridesMap(map: Record<string, any>) {
  try {
    const dir = path.dirname(OVERRIDES_FILE);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(OVERRIDES_FILE, JSON.stringify(map, null, 2));
  } catch (err) {
    console.error('Error saving debar overrides:', err);
  }
}

export async function getAttendanceDefaulters(thresholdPercentage = 75) {
  const attendanceRepo = AppDataSource.getRepository(AttendanceSession);
  const studentRepo = AppDataSource.getRepository(Student);

  const sessions = await attendanceRepo.find();
  const allStudents = await studentRepo.find({
    relations: { user: true, section: { specialization_branch: true } },
  });

  // Calculate per-student attendance stats across sessions
  const statsMap = new Map<string, { totalSessions: number; attended: number; subjects: Set<string> }>();

  for (const s of sessions) {
    for (const r of s.records) {
      if (!statsMap.has(r.student_id)) {
        statsMap.set(r.student_id, { totalSessions: 0, attended: 0, subjects: new Set() });
      }
      const item = statsMap.get(r.student_id)!;
      item.totalSessions += 1;
      item.subjects.add(s.subject_code);
      if (r.status === 'present' || r.status === 'late') {
        item.attended += 1;
      }
    }
  }

  const overrides = getDebarOverridesMap();
  const defaulters: any[] = [];
  let debarredCount = 0;

  for (const stu of allStudents) {
    const stats = statsMap.get(stu.user_id);
    if (stats && stats.totalSessions > 0) {
      const pct = Math.round((stats.attended / stats.totalSessions) * 100);
      if (pct < thresholdPercentage) {
        const hasOverride = !!overrides[stu.user_id];
        if (!hasOverride) debarredCount += 1;

        defaulters.push({
          roll_number: stu.user_id,
          name: `${stu.first_name} ${stu.last_name}`,
          semester: stu.current_semester,
          branch: stu.section?.specialization_branch?.specialization_branch_code ?? 'CSE',
          total_sessions: stats.totalSessions,
          attended_sessions: stats.attended,
          attendance_percentage: pct,
          status: hasOverride ? 'Exemption Granted (Allowed for End-Term)' : 'Debarred from End-Term Examination',
          is_exempted: hasOverride,
          override_reason: hasOverride ? overrides[stu.user_id].reason : null,
          approved_at: hasOverride ? overrides[stu.user_id].approved_at : null,
          approved_by: hasOverride ? overrides[stu.user_id].approved_by : null,
        });
      }
    }
  }

  return {
    threshold_percentage: thresholdPercentage,
    defaulters_count: debarredCount,
    total_flagged: defaulters.length,
    defaulters,
  };
}

export async function overrideDebar(studentId: string, reason: string, approvedBy = 'Dean & Academic Council') {
  if (!studentId || !reason) throw new HttpError(400, 'Student ID and justification reason are required.');

  const studentRepo = AppDataSource.getRepository(Student);
  const student = await studentRepo.findOne({ where: { user_id: studentId } });
  if (!student) throw new HttpError(404, `Student with ID ${studentId} not found.`);

  const map = getDebarOverridesMap();
  map[studentId] = {
    student_id: studentId,
    reason: reason.trim(),
    approved_by: approvedBy,
    approved_at: new Date().toISOString(),
  };
  saveDebarOverridesMap(map);

  return {
    message: `Debar override approved for student ${studentId} (${student.first_name} ${student.last_name}).`,
    override: map[studentId],
  };
}

export async function revokeDebarOverride(studentId: string) {
  const map = getDebarOverridesMap();
  if (map[studentId]) {
    delete map[studentId];
    saveDebarOverridesMap(map);
  }
  return { message: `Debar override revoked for student ${studentId}.` };
}

export async function addCourse(data: {
  subject_code: string;
  subject_name: string;
  credits?: number;
  semester?: number;
  course_type?: 'core' | 'stream_elective' | 'open_elective' | 'lab';
  stream_name?: string | null;
  branch_code?: string | null;
  teacher_id?: string | null;
}) {
  const subRepo = AppDataSource.getRepository(Subject);
  const branchRepo = AppDataSource.getRepository(SpecializationBranch);

  const cleanCode = data.subject_code.trim().toUpperCase();
  const existing = await subRepo.findOne({ where: { subject_code: cleanCode } });
  if (existing) {
    throw new HttpError(400, `Course with code ${cleanCode} already exists.`);
  }

  let branch: SpecializationBranch | null = null;
  if (data.branch_code) {
    branch = await branchRepo.findOne({ where: { specialization_branch_code: data.branch_code.trim().toUpperCase() } });
  }

  const subject = subRepo.create({
    subject_code: cleanCode,
    subject_name: data.subject_name.trim(),
    credits: data.credits ? Number(data.credits) : 3,
    semester: data.semester ? Number(data.semester) : 5,
    course_type: data.course_type || 'core',
    stream_name: data.stream_name && data.stream_name.trim() ? data.stream_name.trim() : null,
    specialization_branch: branch || undefined,
  });

  await subRepo.save(subject);

  if (data.teacher_id && data.teacher_id.trim()) {
    try {
      await assignCourse({
        subject_code: cleanCode,
        teacher_id: data.teacher_id.trim(),
        semester: subject.semester,
      });
    } catch (err) {
      console.error('Error auto-assigning course to teacher:', err);
    }
  }

  return subject;
}

export async function assignCourse(data: {
  subject_code: string;
  teacher_id: string;
  semester?: number;
  section_code?: string;
  academic_year?: string;
}) {
  const subRepo = AppDataSource.getRepository(Subject);
  const teacherRepo = AppDataSource.getRepository(Teacher);
  const taRepo = AppDataSource.getRepository(TeachingAssignment);
  const sectionRepo = AppDataSource.getRepository(Section);

  const cleanCode = data.subject_code.trim().toUpperCase();
  const cleanTeacherId = data.teacher_id.trim();

  const subject = await subRepo.findOne({ where: { subject_code: cleanCode } });
  if (!subject) throw new HttpError(404, `Course with code ${cleanCode} not found.`);

  const teacher = await teacherRepo.findOne({ where: { user_id: cleanTeacherId } });
  if (!teacher) throw new HttpError(404, `Teacher with ID ${cleanTeacherId} not found.`);

  const sectionCode = data.section_code || 'CS-A';
  let section = await sectionRepo.findOne({ where: { section_code: sectionCode } });
  if (!section) {
    section = await sectionRepo.findOne({ where: { section_code: 'CS-A' } });
  }

  // Check if an existing assignment for this course exists
  let assignment = await taRepo.findOne({
    where: { subject: { subject_code: cleanCode } },
    relations: { subject: true, teacher: true, section: true },
  });

  if (assignment) {
    assignment.teacher = teacher;
    assignment.semester = data.semester || subject.semester || assignment.semester;
    assignment.academic_year = data.academic_year || assignment.academic_year || '2026-2027';
    if (section) assignment.section = section;
    await taRepo.save(assignment);
  } else {
    assignment = taRepo.create({
      subject,
      teacher,
      semester: data.semester || subject.semester || 5,
      academic_year: data.academic_year || '2026-2027',
      section: section || undefined,
    });
    await taRepo.save(assignment);
  }

  return {
    assignment_id: assignment.id,
    subject_code: cleanCode,
    subject_name: subject.subject_name,
    teacher_id: cleanTeacherId,
    teacher_name: `${teacher.first_name} ${teacher.last_name}`,
    semester: assignment.semester,
    message: `Successfully assigned ${cleanCode} (${subject.subject_name}) to Prof. ${teacher.first_name} ${teacher.last_name}.`,
  };
}

export async function removeCourse(subject_code: string) {
  const subRepo = AppDataSource.getRepository(Subject);
  const taRepo = AppDataSource.getRepository(TeachingAssignment);

  const cleanCode = subject_code.trim().toUpperCase();
  const subject = await subRepo.findOne({ where: { subject_code: cleanCode } });
  if (!subject) {
    throw new HttpError(404, `Course with code ${cleanCode} not found.`);
  }

  const assignments = await taRepo.find({ where: { subject: { subject_code: cleanCode } } });
  if (assignments.length > 0) {
    await taRepo.remove(assignments);
  }

  await subRepo.remove(subject);
  return { message: `Course ${cleanCode} (${subject.subject_name}) removed successfully.` };
}

export async function addFaculty(data: {
  teacher_id: string;
  first_name: string;
  last_name: string;
  department: string;
  password?: string;
  branch_code?: string;
}) {
  const userRepo = AppDataSource.getRepository(User);
  const teacherRepo = AppDataSource.getRepository(Teacher);

  const cleanId = data.teacher_id.trim();
  const existingUser = await userRepo.findOne({ where: { identification_number: cleanId } });
  if (existingUser) {
    throw new HttpError(400, `User with ID ${cleanId} already exists.`);
  }

  const rawPassword = data.password && data.password.trim() ? data.password.trim() : 'faculty123';
  const passwordHash = await bcrypt.hash(rawPassword, 10);

  const user = userRepo.create({
    identification_number: cleanId,
    role: 'teacher',
    password_hash: passwordHash,
    is_active: true,
    is_staff: true,
    is_superuser: false,
  });
  await userRepo.save(user);

  const teacher = teacherRepo.create({
    user_id: cleanId,
    user,
    first_name: data.first_name.trim(),
    last_name: data.last_name.trim(),
    department: data.department ? data.department.trim() : 'School of Computing',
    specialization_branch_code: data.branch_code ? data.branch_code.trim() : null,
  });
  await teacherRepo.save(teacher);

  return {
    teacher_id: cleanId,
    name: `${teacher.first_name} ${teacher.last_name}`,
    department: teacher.department,
    initial_password: rawPassword,
    message: `Faculty member ${cleanId} registered successfully with password.`,
  };
}

export async function removeFaculty(teacher_id: string) {
  const teacherRepo = AppDataSource.getRepository(Teacher);
  const userRepo = AppDataSource.getRepository(User);
  const taRepo = AppDataSource.getRepository(TeachingAssignment);

  const cleanId = teacher_id.trim();
  const teacher = await teacherRepo.findOne({ where: { user_id: cleanId } });
  if (!teacher) {
    throw new HttpError(404, `Faculty with ID ${cleanId} not found.`);
  }

  const assignments = await taRepo.find({ where: { teacher: { user_id: cleanId } } });
  if (assignments.length > 0) {
    await taRepo.remove(assignments);
  }

  await teacherRepo.remove(teacher);
  const user = await userRepo.findOne({ where: { identification_number: cleanId } });
  if (user) {
    await userRepo.remove(user);
  }

  return { message: `Faculty member ${cleanId} removed successfully.` };
}

export async function lockStudentStream(studentId: string, streamName: string) {
  const studentRepo = AppDataSource.getRepository(Student);
  const student = await studentRepo.findOne({
    where: { user_id: studentId },
    relations: { user: true },
  });

  if (!student) throw new HttpError(404, 'Student not found');

  student.enrolled_stream = streamName;
  await studentRepo.save(student);

  return {
    message: `Stream locked to ${streamName} for student ${student.first_name} ${student.last_name} (${studentId})`,
    student_id: studentId,
    enrolled_stream: streamName,
  };
}

export async function getProctoringIncidents() {
  const incidentRepo = AppDataSource.getRepository(ProctoringIncident);
  return incidentRepo.find({
    order: { created_at: 'DESC' },
  });
}

export async function updateIncidentStatus(id: number, status: 'reviewed' | 'penalized' | 'dismissed') {
  const incidentRepo = AppDataSource.getRepository(ProctoringIncident);
  const incident = await incidentRepo.findOne({ where: { id } });
  if (!incident) throw new HttpError(404, 'Incident not found');

  incident.status = status;
  await incidentRepo.save(incident);

  return incident;
}

