import { Router } from "express";
import rateLimit from "express-rate-limit";
import { authMiddleware } from "../middlewares/authMiddleware";
import { roleMiddleware } from "../middlewares/roleMiddleware";
import {
  managementReport,
  managementReportExport,
  managementReportOptions,
} from "../controllers/managementReportController";
const managementReportRoutes = Router();
managementReportRoutes.use(authMiddleware, roleMiddleware(["MANAGER"]));
const limit = (max: number) =>
  rateLimit({
    windowMs: 5 * 60 * 1000,
    max,
    keyGenerator: (request) => request.user.id,
    standardHeaders: true,
    legacyHeaders: false,
    skip: () => process.env.NODE_ENV === "test",
    message: {
      message: "Muitos relatórios solicitados. Aguarde alguns minutos.",
    },
  });
managementReportRoutes.get("/options", limit(60), managementReportOptions);
managementReportRoutes.get(
  "/export/:format",
  limit(10),
  managementReportExport,
);
managementReportRoutes.get("/", limit(30), managementReport);
export { managementReportRoutes };
