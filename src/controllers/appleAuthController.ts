import type { Request, Response } from "express";
import { AuthProvider } from "@prisma/client";
import { createAppleAuthenticationChallenge, startAppleAuthentication } from "../services/appleAuthService";
import { completeSocialRegistration, resendSocialAccountLinkCode, verifySocialAccountLink } from "../services/socialAuthService";
import { appleAuthenticationSchema, completeGoogleRegistrationSchema, resendGoogleAccountLinkCodeSchema, verifyGoogleAccountLinkSchema } from "../validators/authValidator";

function noStore(response: Response) {
  response.setHeader("Cache-Control", "no-store");
  response.setHeader("Pragma", "no-cache");
}
export async function mobileAppleChallenge(_request: Request, response: Response) {
  noStore(response);
  return response.json(await createAppleAuthenticationChallenge());
}
export async function mobileAppleAuthentication(request: Request, response: Response) {
  noStore(response);
  const result = await startAppleAuthentication(appleAuthenticationSchema.parse(request.body));
  return response.status(result.nextStep === "AUTHENTICATED" ? 200 : 202).json(result);
}
export async function completeMobileAppleRegistration(request: Request, response: Response) {
  noStore(response);
  return response.status(201).json(await completeSocialRegistration(completeGoogleRegistrationSchema.parse(request.body), AuthProvider.APPLE));
}
export async function verifyMobileAppleAccountLink(request: Request, response: Response) {
  noStore(response);
  const { continuationToken, code } = verifyGoogleAccountLinkSchema.parse(request.body);
  return response.json(await verifySocialAccountLink(continuationToken, code, AuthProvider.APPLE));
}
export async function resendMobileAppleAccountLinkCode(request: Request, response: Response) {
  noStore(response);
  const { continuationToken } = resendGoogleAccountLinkCodeSchema.parse(request.body);
  return response.json(await resendSocialAccountLinkCode(continuationToken, AuthProvider.APPLE));
}
