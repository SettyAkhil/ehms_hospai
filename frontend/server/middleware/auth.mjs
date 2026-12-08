// Role-Based Access Control and User Context Middleware

export function extractUserContext(req, res, next) {
  // Read authenticated user info from request headers; do not synthesize admin defaults.
  const userId = req.headers['x-user-id'] || null;
  const username = req.headers['x-user-username'] || req.headers['x-actor-name'] || null;
  const rawRole = (req.headers['x-user-role'] || '').toUpperCase();
  const normalizedRole = rawRole ? (rawRole.startsWith('ROLE_') ? rawRole : `ROLE_${rawRole}`) : '';
  const role = normalizedRole;
  const employeeId = req.headers['x-employee-id'] || null;
  const hospitalCode = req.headers['x-hospital-code'] || null;
  const parsedHospitalId = parseInt(req.headers['x-hospital-id'] || '', 10);
  const hospitalId = Number.isFinite(parsedHospitalId) ? parsedHospitalId : null;

  const isAdmin = ['ROLE_SUPERADMIN', 'ROLE_ADMIN', 'ROLE_HR', 'ROLE_HR_ADMIN'].includes(role);
  const isDoctor = role === 'ROLE_DOCTOR';
  const isNurse = role === 'ROLE_NURSE';
  const isStaff = Boolean(userId) && !isAdmin;

  req.user = userId
    ? {
        userId,
        username,
        role,
        employeeId,
        hospitalCode,
        hospitalId,
        isAdmin,
        isDoctor,
        isNurse,
        isStaff,
      }
    : null;

  next();
}

export function requireHrAdmin(req, res, next) {
  if (!req.user || !req.user.isAdmin) {
    return res.status(403).json({
      error: 'Forbidden: HR Administrator privileges required.',
      requiredRole: ['ROLE_SUPERADMIN', 'ROLE_ADMIN', 'ROLE_HR'],
    });
  }
  next();
}

export function requireAuth(req, res, next) {
  if (!req.user || !req.user.userId) {
    return res.status(401).json({
      error: 'Unauthorized: Authentication credentials required.',
    });
  }
  next();
}
