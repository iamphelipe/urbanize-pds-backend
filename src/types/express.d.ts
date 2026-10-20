declare namespace Express {
  export interface Request {
    user: {
      municipalityId: string | undefined;
      departmentId: string | undefined;
      id: string;
      role: string;
      sessionVersion: number;
    };
  }
}
