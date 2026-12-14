import { adminExecutorRoutes } from "./adminExecutorRoutes";
import { staffTemporaryPasswordRoutes } from "./staffTemporaryPasswordRoutes";
import { abuseReportRoutes } from "./abuseReportRoutes";
import { managementReportRoutes } from "./managementReportRoutes";
import { mobileAppleChallenge, mobileAppleAuthentication, completeMobileAppleRegistration, verifyMobileAppleAccountLink, resendMobileAppleAccountLinkCode } from "../controllers/appleAuthController";
import { Router } from "express";
import { upload } from "../config/multer";
import { completionPhotoUpload } from "../middlewares/completionPhotoUpload";
import { trustedOriginMiddleware } from "../middlewares/trustedOriginMiddleware";

import {
  register,
  login,
  mobileLogin,
  refresh,
  mobileRefresh,
  logout,
  mobileLogout,
  verifyCitizenEmail,
  resendCitizenVerificationCode,
  mobileGoogleAuthentication,
  completeMobileGoogleRegistration,
  verifyMobileGoogleAccountLink,
  resendMobileGoogleAccountLinkCode,
  requestPasswordRecoveryController,
  verifyPasswordRecoveryCodeController,
  resetPasswordWithRecoveryController,
} from "../controllers/authController";

import {
  confirmDeletion,
  reactivateAccount,
  requestDeletionCode,
} from "../controllers/citizenAccountDeletionController";

import { getManagerDashboardStats } from "../controllers/managerDashboardController";
import { getDepartmentDashboardStats } from "../controllers/departmentDashboardController";
import { executorStats } from "../controllers/executorDashboardController";

import { adminStats } from "../controllers/dashboardController";

import {
  getMyAddress,
  createMyAddress,
  updateMyAddress,
} from "../controllers/citizenAddressController";

import {
  createManager,
  createExecutor,
  createDepartmentManager,
  listUsersController,
  getAdminUserAddressController,
  updateUserRoleController,
  updateUserStatusController,
  updateUserController,
  resetUserPasswordController,
  listExecutorsController,
  updateExecutorStatusController,
  updateDepartmentManagerStatusController,
} from "../controllers/userController";

import {
  create as createMunicipality,
  list as listMunicipalities,
  availability as checkMunicipalityAvailability,
  findById as findMunicipalityById,
  update as updateMunicipality,
  remove as removeMunicipality,
} from "../controllers/municipalityController";

import {
  create,
  list,
  listMy,
  updateStatus,
  updatePriority,
  findById,
  listHistory,
  listMap,
  stats,
  locationStats,
  monthlyStats,
  listImages,
  deleteServiceRequestImageController,
  assignExecutors,
  removeExecutor,
  listMyAssigned,
  completeExecutorServiceRequestController,
  completeSecretaryServiceRequestController,
  assumeSecretaryExecutionController,
  listThirdPartyProvidersController,
  listThirdPartyHistoryController,
  forwardToDepartment,
  validateCompletion,
  returnToManager,
  rejectCompletion,
} from "../controllers/serviceRequestController";

import {
  changeMyPasswordController,
  confirmMyEmailChangeController,
  getMyProfileController,
  requestMyEmailChangeController,
  requestStaffEmailChangeController,
  confirmStaffEmailChangeController,
  updateMyProfileController,
} from "../controllers/profileController";
import { staffEmailChangeRoles } from "../services/profileService";

import {
  create as createDepartment,
  list as listDepartments,
  findById as findDepartmentById,
  update as updateDepartment,
  listAvailableCategories,
} from "../controllers/departmentController";
import {
  create as createMunicipalityRegion,
  list as listMunicipalityRegions,
  findById as findMunicipalityRegionById,
  update as updateMunicipalityRegion,
  listAvailable as listAvailableMunicipalityRegions,
} from "../controllers/municipalityRegionController";

import { authMiddleware } from "../middlewares/authMiddleware";
import { roleMiddleware } from "../middlewares/roleMiddleware";
import {
  adminActionRateLimit,
  authSessionRateLimit,
  loginRateLimit,
  registerRateLimit,
  uploadActionRateLimit,
  emailVerificationRateLimit,
  emailVerificationResendRateLimit,
  passwordRecoveryRequestRateLimit,
  passwordRecoveryVerifyRateLimit,
  passwordRecoveryResetRateLimit,
} from "../middlewares/rateLimitMiddleware";

import {
  accountDeletionCodeRateLimit,
  accountDeletionConfirmationRateLimit,
  accountReactivationRateLimit,
} from "../middlewares/citizenAccountDeletionRateLimitMiddleware";
import {
  citizenEmailChangeCodeRateLimit,
  citizenEmailChangeConfirmationRateLimit,
} from "../middlewares/citizenEmailChangeRateLimitMiddleware";
import {
  claimSupportTicketController,
  createSupportRealtimeSessionController,
  createSupportTicketController,
  getSupportTicketController,
  listSupportMessagesController,
  listSupportTicketsController,
  markSupportTicketReadController,
  sendSupportMessageController,
  transferSupportTicketController,
  updateSupportTicketStatusController,
} from "../controllers/supportController";
import {
  listNotificationsController,
  markAllNotificationsReadController,
  markNotificationReadController,
  unreadNotificationsCountController,
} from "../controllers/notificationController";
import {
  registerPushTokenController,
  unregisterPushTokenController,
} from "../controllers/pushTokenController";
import {
  supportMessageRateLimit,
  supportTicketCreateRateLimit,
} from "../middlewares/rateLimitMiddleware";

const routes = Router();
routes.use(staffTemporaryPasswordRoutes);
routes.use(adminExecutorRoutes);
routes.use(abuseReportRoutes);
routes.use("/reports/management", managementReportRoutes);

routes.get("/", (request, response) => {
  return response.json({
    message: "Urbanize API",
  });
});

routes.get("/me", authMiddleware, getMyProfileController);

routes.patch(
  "/me",
  authMiddleware,
  adminActionRateLimit,
  updateMyProfileController,
);

routes.patch(
  "/me/password",
  authMiddleware,
  adminActionRateLimit,
  changeMyPasswordController,
);

routes.post(
  "/me/email-change/request-code",
  authMiddleware,
  roleMiddleware(["CITIZEN"]),
  citizenEmailChangeCodeRateLimit,
  requestMyEmailChangeController,
);

routes.post(
  "/me/email-change/confirm",
  authMiddleware,
  roleMiddleware(["CITIZEN"]),
  citizenEmailChangeConfirmationRateLimit,
  confirmMyEmailChangeController,
);

routes.post(
  "/me/staff-email-change/request-code",
  authMiddleware,
  roleMiddleware(staffEmailChangeRoles),
  citizenEmailChangeCodeRateLimit,
  requestStaffEmailChangeController,
);

routes.post(
  "/me/staff-email-change/confirm",
  authMiddleware,
  roleMiddleware(staffEmailChangeRoles),
  citizenEmailChangeConfirmationRateLimit,
  confirmStaffEmailChangeController,
);

routes.post(
  "/me/account-deletion/request-code",
  authMiddleware,
  roleMiddleware(["CITIZEN"]),
  accountDeletionCodeRateLimit,
  requestDeletionCode,
);

routes.post(
  "/me/account-deletion/confirm",
  authMiddleware,
  roleMiddleware(["CITIZEN"]),
  accountDeletionConfirmationRateLimit,
  confirmDeletion,
);

routes.get(
  "/me/address",
  authMiddleware,
  roleMiddleware(["CITIZEN"]),
  getMyAddress,
);

routes.post(
  "/me/address",
  authMiddleware,
  roleMiddleware(["CITIZEN"]),
  adminActionRateLimit,
  createMyAddress,
);

routes.put(
  "/me/address",
  authMiddleware,
  roleMiddleware(["CITIZEN"]),
  adminActionRateLimit,
  updateMyAddress,
);

routes.get(
  "/admin",
  authMiddleware,
  roleMiddleware(["ADMIN"]),
  (request, response) => {
    return response.json({
      message: "Bem-vindo administrador",
    });
  },
);

// Auth
routes.post("/auth/register", registerRateLimit, register);
routes.post(
  "/auth/mobile/verify-email",
  emailVerificationRateLimit,
  verifyCitizenEmail,
);

routes.post(
  "/auth/mobile/resend-verification-code",
  emailVerificationResendRateLimit,
  resendCitizenVerificationCode,
);

routes.post(
  "/auth/account-reactivation",
  accountReactivationRateLimit,
  reactivateAccount,
);
routes.post(
  "/auth/password-recovery/request",
  passwordRecoveryRequestRateLimit,
  requestPasswordRecoveryController,
);

routes.post(
  "/auth/password-recovery/verify",
  passwordRecoveryVerifyRateLimit,
  verifyPasswordRecoveryCodeController,
);

routes.post(
  "/auth/password-recovery/reset",
  passwordRecoveryResetRateLimit,
  resetPasswordWithRecoveryController,
);
routes.post("/auth/login", loginRateLimit, login);
routes.post(
  "/auth/refresh",
  trustedOriginMiddleware,
  authSessionRateLimit,
  refresh,
);
routes.post(
  "/auth/logout",
  trustedOriginMiddleware,
  authSessionRateLimit,
  logout,
);

routes.post("/auth/mobile/login", loginRateLimit, mobileLogin);
routes.post("/auth/mobile/google", loginRateLimit, mobileGoogleAuthentication);

routes.post("/auth/mobile/apple/challenge", loginRateLimit, mobileAppleChallenge);
routes.post("/auth/mobile/apple", loginRateLimit, mobileAppleAuthentication);
routes.post("/auth/mobile/apple/complete-registration", loginRateLimit, completeMobileAppleRegistration);
routes.post("/auth/mobile/apple/verify-link", loginRateLimit, verifyMobileAppleAccountLink);
routes.post("/auth/mobile/apple/resend-link-code", loginRateLimit, resendMobileAppleAccountLinkCode);


routes.post(
  "/auth/mobile/google/complete-registration",
  registerRateLimit,
  completeMobileGoogleRegistration,
);

routes.post(
  "/auth/mobile/google/verify-link",
  emailVerificationRateLimit,
  verifyMobileGoogleAccountLink,
);

routes.post(
  "/auth/mobile/google/resend-link-code",
  emailVerificationResendRateLimit,
  resendMobileGoogleAccountLinkCode,
);
routes.post("/auth/mobile/refresh", authSessionRateLimit, mobileRefresh);
routes.post("/auth/mobile/logout", authSessionRateLimit, mobileLogout);

// Users
routes.post(
  "/users/managers",
  authMiddleware,
  roleMiddleware(["ADMIN"]),
  adminActionRateLimit,
  createManager,
);

routes.post(
  "/users/executors",
  authMiddleware,
  roleMiddleware(["ADMIN", "DEPARTMENT_MANAGER"]),
  adminActionRateLimit,
  createExecutor,
);

routes.get(
  "/users/executors",
  authMiddleware,
  roleMiddleware(["MANAGER", "DEPARTMENT_MANAGER"]),
  listExecutorsController,
);

routes.patch(
  "/users/executors/:userId/status",
  authMiddleware,
  roleMiddleware(["MANAGER", "DEPARTMENT_MANAGER"]),
  adminActionRateLimit,
  updateExecutorStatusController,
);

routes.patch(
  "/users/department-managers/:userId/status",
  authMiddleware,
  roleMiddleware(["MANAGER"]),
  adminActionRateLimit,
  updateDepartmentManagerStatusController,
);

routes.get(
  "/users",
  authMiddleware,
  roleMiddleware(["ADMIN", "MANAGER"]),
  listUsersController,
);

routes.get(
  "/users/:userId/address",
  authMiddleware,
  roleMiddleware(["ADMIN"]),
  getAdminUserAddressController,
);

routes.patch(
  "/users/:userId",
  authMiddleware,
  roleMiddleware(["ADMIN", "MANAGER"]),
  adminActionRateLimit,
  updateUserController,
);

routes.patch(
  "/users/:userId/role",
  authMiddleware,
  roleMiddleware(["ADMIN"]),
  adminActionRateLimit,
  updateUserRoleController,
);

routes.patch(
  "/users/:userId/status",
  authMiddleware,
  roleMiddleware(["ADMIN"]),
  adminActionRateLimit,
  updateUserStatusController,
);

routes.patch(
  "/users/:userId/password",
  authMiddleware,
  roleMiddleware(["ADMIN"]),
  adminActionRateLimit,
  resetUserPasswordController,
);

routes.get(
  "/dashboard/admin/stats",
  authMiddleware,
  roleMiddleware(["ADMIN"]),
  adminStats,
);

routes.get(
  "/dashboard/manager/stats",
  authMiddleware,
  roleMiddleware(["MANAGER"]),
  getManagerDashboardStats,
);

routes.get(
  "/dashboard/department/stats",
  authMiddleware,
  roleMiddleware(["DEPARTMENT_MANAGER"]),
  getDepartmentDashboardStats,
);

routes.get(
  "/dashboard/executor/stats",
  authMiddleware,
  roleMiddleware(["EXECUTOR"]),
  executorStats,
);

// Municipalities
routes.post(
  "/municipalities",
  authMiddleware,
  roleMiddleware(["ADMIN"]),
  adminActionRateLimit,
  createMunicipality,
);

routes.get(
  "/municipalities",
  authMiddleware,
  roleMiddleware(["ADMIN"]),
  listMunicipalities,
);

routes.get("/municipalities/availability", checkMunicipalityAvailability);

routes.get(
  "/municipalities/:id",
  authMiddleware,
  roleMiddleware(["ADMIN"]),
  findMunicipalityById,
);

routes.put(
  "/municipalities/:id",
  authMiddleware,
  roleMiddleware(["ADMIN"]),
  adminActionRateLimit,
  updateMunicipality,
);

routes.delete(
  "/municipalities/:id",
  authMiddleware,
  roleMiddleware(["ADMIN"]),
  adminActionRateLimit,
  removeMunicipality,
);

// Municipality districts
routes.post(
  "/municipality-regions",
  authMiddleware,
  roleMiddleware(["MANAGER"]),
  adminActionRateLimit,
  createMunicipalityRegion,
);

routes.get(
  "/municipality-regions",
  authMiddleware,
  roleMiddleware(["MANAGER"]),
  listMunicipalityRegions,
);

routes.get(
  "/municipality-regions/available",
  listAvailableMunicipalityRegions,
);

routes.get(
  "/municipality-regions/:id",
  authMiddleware,
  roleMiddleware(["MANAGER"]),
  findMunicipalityRegionById,
);

routes.put(
  "/municipality-regions/:id",
  authMiddleware,
  roleMiddleware(["MANAGER"]),
  adminActionRateLimit,
  updateMunicipalityRegion,
);
// Departments
routes.post(
  "/departments",
  authMiddleware,
  roleMiddleware(["ADMIN", "MANAGER"]),
  adminActionRateLimit,
  createDepartment,
);

routes.post(
  "/departments/:id/managers",
  authMiddleware,
  roleMiddleware(["ADMIN", "MANAGER"]),
  adminActionRateLimit,
  createDepartmentManager,
);

routes.get(
  "/departments",
  authMiddleware,
  roleMiddleware(["ADMIN", "MANAGER"]),
  listDepartments,
);

routes.get(
  "/service-request-categories",
  authMiddleware,
  roleMiddleware(["CITIZEN"]),
  listAvailableCategories,
);

routes.get(
  "/departments/:id",
  authMiddleware,
  roleMiddleware(["ADMIN", "MANAGER"]),
  findDepartmentById,
);

routes.patch(
  "/departments/:id",
  authMiddleware,
  roleMiddleware(["ADMIN", "MANAGER"]),
  adminActionRateLimit,
  updateDepartment,
);

// Atendimento e Suporte
routes.post(
  "/support/realtime-session",
  authMiddleware,
  roleMiddleware(["CITIZEN", "ADMIN", "MANAGER", "DEPARTMENT_MANAGER"]),
  authSessionRateLimit,
  createSupportRealtimeSessionController,
);

routes.post(
  "/support/tickets",
  authMiddleware,
  roleMiddleware(["CITIZEN"]),
  supportTicketCreateRateLimit,
  createSupportTicketController,
);

routes.get(
  "/support/tickets",
  authMiddleware,
  roleMiddleware(["CITIZEN", "ADMIN", "MANAGER", "DEPARTMENT_MANAGER"]),
  listSupportTicketsController,
);

routes.get(
  "/support/tickets/:id/messages",
  authMiddleware,
  roleMiddleware(["CITIZEN", "ADMIN", "MANAGER", "DEPARTMENT_MANAGER"]),
  listSupportMessagesController,
);

routes.post(
  "/support/tickets/:id/messages",
  authMiddleware,
  roleMiddleware(["CITIZEN", "ADMIN", "MANAGER", "DEPARTMENT_MANAGER"]),
  supportMessageRateLimit,
  sendSupportMessageController,
);

routes.patch(
  "/support/tickets/:id/claim",
  authMiddleware,
  roleMiddleware(["ADMIN", "MANAGER", "DEPARTMENT_MANAGER"]),
  adminActionRateLimit,
  claimSupportTicketController,
);

routes.patch(
  "/support/tickets/:id/status",
  authMiddleware,
  roleMiddleware(["CITIZEN", "ADMIN", "MANAGER", "DEPARTMENT_MANAGER"]),
  adminActionRateLimit,
  updateSupportTicketStatusController,
);

routes.post(
  "/support/tickets/:id/transfer",
  authMiddleware,
  roleMiddleware(["ADMIN", "MANAGER", "DEPARTMENT_MANAGER"]),
  adminActionRateLimit,
  transferSupportTicketController,
);

routes.post(
  "/support/tickets/:id/read",
  authMiddleware,
  roleMiddleware(["CITIZEN", "ADMIN", "MANAGER", "DEPARTMENT_MANAGER"]),
  supportMessageRateLimit,
  markSupportTicketReadController,
);

routes.get(
  "/support/tickets/:id",
  authMiddleware,
  roleMiddleware(["CITIZEN", "ADMIN", "MANAGER", "DEPARTMENT_MANAGER"]),
  getSupportTicketController,
);

// Notifications
routes.get(
  "/notifications",
  authMiddleware,
  roleMiddleware([
    "ADMIN",
    "MANAGER",
    "DEPARTMENT_MANAGER",
    "EXECUTOR",
    "CITIZEN",
  ]),
  listNotificationsController,
);

routes.get(
  "/notifications/unread-count",
  authMiddleware,
  roleMiddleware([
    "ADMIN",
    "MANAGER",
    "DEPARTMENT_MANAGER",
    "EXECUTOR",
    "CITIZEN",
  ]),
  unreadNotificationsCountController,
);

routes.patch(
  "/notifications/read-all",
  authMiddleware,
  roleMiddleware([
    "ADMIN",
    "MANAGER",
    "DEPARTMENT_MANAGER",
    "EXECUTOR",
    "CITIZEN",
  ]),
  markAllNotificationsReadController,
);

routes.patch(
  "/notifications/:id/read",
  authMiddleware,
  roleMiddleware([
    "ADMIN",
    "MANAGER",
    "DEPARTMENT_MANAGER",
    "EXECUTOR",
    "CITIZEN",
  ]),
  markNotificationReadController,
);

// Push tokens
routes.post(
  "/push-tokens",
  authMiddleware,
  registerPushTokenController,
);

routes.delete(
  "/push-tokens",
  authMiddleware,
  unregisterPushTokenController,
);

// Service Requests
routes.post(
  "/service-requests",
  authMiddleware,
  roleMiddleware(["CITIZEN"]),
  uploadActionRateLimit,
  upload.array("images", 5),
  create,
);

routes.get(
  "/service-requests/my",
  authMiddleware,
  roleMiddleware(["CITIZEN"]),
  listMy,
);

routes.get(
  "/service-requests/map",
  authMiddleware,
  roleMiddleware(["ADMIN", "MANAGER", "DEPARTMENT_MANAGER"]),
  listMap,
);

routes.get(
  "/service-requests/stats",
  authMiddleware,
  roleMiddleware(["ADMIN", "MANAGER"]),
  stats,
);

routes.get(
  "/service-requests/stats/location",
  authMiddleware,
  roleMiddleware(["ADMIN", "MANAGER"]),
  locationStats,
);

routes.get(
  "/service-requests/stats/monthly",
  authMiddleware,
  roleMiddleware(["ADMIN", "MANAGER"]),
  monthlyStats,
);

routes.get(
  "/service-requests/images",
  authMiddleware,
  roleMiddleware(["ADMIN", "MANAGER"]),
  listImages,
);

routes.get(
  "/service-requests",
  authMiddleware,
  roleMiddleware(["ADMIN", "MANAGER", "DEPARTMENT_MANAGER"]),
  list,
);

routes.get(
  "/service-requests/:id/history",
  authMiddleware,
  roleMiddleware([
    "ADMIN",
    "MANAGER",
    "DEPARTMENT_MANAGER",
    "CITIZEN",
    "EXECUTOR",
  ]),
  listHistory,
);

routes.patch(
  "/service-requests/:id/forward-to-department",
  authMiddleware,
  roleMiddleware(["MANAGER"]),
  adminActionRateLimit,
  forwardToDepartment,
);

routes.patch(
  "/service-requests/:id/priority",
  authMiddleware,
  roleMiddleware(["MANAGER", "DEPARTMENT_MANAGER"]),
  adminActionRateLimit,
  updatePriority,
);

routes.patch(
  "/service-requests/:id/assign-executor",
  authMiddleware,
  roleMiddleware(["DEPARTMENT_MANAGER"]),
  adminActionRateLimit,
  assignExecutors,
);

routes.delete(
  "/service-requests/:id/executors/:executorId",
  authMiddleware,
  roleMiddleware(["DEPARTMENT_MANAGER"]),
  adminActionRateLimit,
  removeExecutor,
);

routes.get(
  "/service-requests/executor/my",
  authMiddleware,
  roleMiddleware(["EXECUTOR"]),
  listMyAssigned,
);

routes.patch(
  "/service-requests/:id/validate-completion",
  authMiddleware,
  roleMiddleware(["DEPARTMENT_MANAGER"]),
  adminActionRateLimit,
  validateCompletion,
);

routes.patch(
  "/service-requests/:id/reject-completion",
  authMiddleware,
  roleMiddleware(["DEPARTMENT_MANAGER"]),
  adminActionRateLimit,
  rejectCompletion,
);

routes.patch(
  "/service-requests/:id/complete",
  authMiddleware,
  roleMiddleware(["EXECUTOR"]),
  uploadActionRateLimit,
  completionPhotoUpload,
  completeExecutorServiceRequestController,
);

routes.patch(
  "/service-requests/:id/assume-execution",
  authMiddleware,
  roleMiddleware(["DEPARTMENT_MANAGER"]),
  adminActionRateLimit,
  assumeSecretaryExecutionController,
);

routes.patch(
  "/service-requests/:id/department-completion",
  authMiddleware,
  roleMiddleware(["DEPARTMENT_MANAGER"]),
  uploadActionRateLimit,
  completionPhotoUpload,
  completeSecretaryServiceRequestController,
);

routes.get(
  "/third-party-providers",
  authMiddleware,
  roleMiddleware(["MANAGER", "DEPARTMENT_MANAGER"]),
  listThirdPartyProvidersController,
);

routes.get(
  "/third-party-providers/:id/history",
  authMiddleware,
  roleMiddleware(["MANAGER", "DEPARTMENT_MANAGER"]),
  listThirdPartyHistoryController,
);

routes.patch(
  "/service-requests/:id/return-to-manager",
  authMiddleware,
  roleMiddleware(["DEPARTMENT_MANAGER"]),
  adminActionRateLimit,
  returnToManager,
);

routes.get(
  "/service-requests/:id",
  authMiddleware,
  roleMiddleware([
    "ADMIN",
    "MANAGER",
    "DEPARTMENT_MANAGER",
    "CITIZEN",
    "EXECUTOR",
  ]),
  findById,
);

routes.patch(
  "/service-requests/:id/status",
  authMiddleware,
  roleMiddleware(["ADMIN", "MANAGER", "EXECUTOR"]),
  adminActionRateLimit,
  updateStatus,
);

routes.delete(
  "/service-requests/:id/image/:imageId",
  authMiddleware,
  roleMiddleware(["ADMIN", "MANAGER"]),
  adminActionRateLimit,
  deleteServiceRequestImageController,
);

export { routes };
