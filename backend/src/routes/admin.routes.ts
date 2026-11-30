import { Router } from 'express';
import * as AdminController from '@/controllers/admin.controller';
import { requireAuth } from '@/middleware/auth';

export const adminRoutes = Router();

// Public/demo accessible stats & curriculum
adminRoutes.get('/stats', AdminController.getStats);
adminRoutes.get('/curriculum', AdminController.getCurriculum);

// Course management
adminRoutes.post('/courses', AdminController.addCourse);
adminRoutes.post('/courses/assign', AdminController.assignCourse);
adminRoutes.delete('/courses/:code', AdminController.removeCourse);

// Faculty management
adminRoutes.post('/teachers', AdminController.addTeacher);
adminRoutes.delete('/teachers/:id', AdminController.removeTeacher);

// Attendance debar override
adminRoutes.post('/attendance/override-debar', AdminController.overrideDebar);
adminRoutes.delete('/attendance/override-debar/:student_id', AdminController.revokeDebarOverride);
adminRoutes.get('/students', AdminController.getStudents);
adminRoutes.delete('/students/:id', AdminController.removeStudent);
adminRoutes.get('/teachers', AdminController.getTeachers);
adminRoutes.get('/attendance/defaulters', AdminController.getDefaulters);
adminRoutes.post('/streams/lock', AdminController.lockStream);
adminRoutes.get('/proctoring/incidents', AdminController.getIncidents);
adminRoutes.patch('/proctoring/incidents/:id', AdminController.updateIncident);
