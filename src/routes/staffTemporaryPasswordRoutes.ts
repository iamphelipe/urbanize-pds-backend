import { Router } from "express";
import { z } from "zod";
import { authMiddleware } from "../middlewares/authMiddleware";
import { roleMiddleware } from "../middlewares/roleMiddleware";
import { adminActionRateLimit, authSessionRateLimit } from "../middlewares/rateLimitMiddleware";
import { changeStaffTemporaryPassword, issueStaffTemporaryPassword } from "../services/staffTemporaryPasswordService";
import { newPasswordSchema } from "../validators/passwordValidator";
import { userIdParamSchema } from "../validators/userValidator";

export const staffTemporaryPasswordRoutes = Router();
const changeSchema = z.object({
  ticket: z.string().min(1).max(2048),
  newPassword: newPasswordSchema,
  confirmPassword: z.string().max(256),
}).refine((body) => body.newPassword === body.confirmPassword, {
  path: ["confirmPassword"], message: "As senhas devem ser iguais.",
});

staffTemporaryPasswordRoutes.post("/users/:userId/temporary-password", authMiddleware, roleMiddleware(["ADMIN"]), adminActionRateLimit, async (request, response) => {
  const { userId } = userIdParamSchema.parse(request.params);
  response.set("Cache-Control", "no-store");
  response.status(201).json(await issueStaffTemporaryPassword(userId));
});

staffTemporaryPasswordRoutes.post("/auth/temporary-password/change", authSessionRateLimit, async (request, response) => {
  const { ticket, newPassword } = changeSchema.parse(request.body);
  await changeStaffTemporaryPassword(ticket, newPassword);
  response.set("Cache-Control", "no-store");
  response.json({ message: "Senha alterada. Entre com a nova senha." });
});
