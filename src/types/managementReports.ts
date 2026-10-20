export interface ReportFilters {
  startDate: string;
  endDate: string;
  departmentId?: string;
  categoryId?: string;
  status?: string;
  priority?: string;
  regionId?: string;
  district?: string;
}
export interface ReportSummary {
  received: number;
  completed: number;
  inProgress: number;
  pending: number;
  awaitingValidation: number;
  canceled: number;
  open: number;
  resolutionRate: number;
  completedInPeriod: number;
}
export interface ReportDepartment {
  id: string | null;
  name: string;
  total: number;
  completed: number;
  inProgress: number;
  pending: number;
  awaitingValidation: number;
  open: number;
  resolutionRate: number;
  averageHours: number | null;
  durationSamples: number;
}
export interface ReportCategory {
  id: string | null;
  name: string;
  total: number;
  previousTotal: number;
  share: number;
  growth: number | null;
}
export interface ReportRegion {
  id: string | null;
  name: string;
  total: number;
  categories: { name: string; total: number }[];
}
export interface ReportExecutor {
  id: string;
  name: string;
  department: string;
  assigned: number;
  completed: number;
  inProgress: number;
  submitted: number;
  averageExecutionHours: number | null;
  executionSamples: number;
}
export interface ReportOpenRequest {
  id: string;
  category: string;
  department: string;
  region: string;
  status: string;
  priority: string;
  createdAt: string;
  ageDays: number;
}
export interface ManagementReport {
  municipality: { name: string; state: string };
  filters: ReportFilters;
  generatedAt: string;
  period: {
    start: string;
    endExclusive: string;
    previousStart: string;
    previousEndExclusive: string;
    timezone: string;
  };
  summary: ReportSummary;
  previous: ReportSummary;
  statuses: { status: string; total: number; previousTotal: number }[];
  departments: ReportDepartment[];
  categories: ReportCategory[];
  regions: ReportRegion[];
  executors: ReportExecutor[];
  monthly: {
    month: string;
    received: number;
    completed: number;
    previousReceived: number;
    previousCompleted: number;
  }[];
  timing: {
    averageHours: number | null;
    medianHours: number | null;
    completionSamples: number;
    missingCompletionDates: number;
    averageExecutionHours: number | null;
    executionSamples: number;
    averageValidationHours: number | null;
    validationSamples: number;
    previousAverageHours: number | null;
    previousMedianHours: number | null;
  };
  oldestOpen: ReportOpenRequest[];
  priorities: { priority: string; total: number }[];
  urgentOpen: ReportOpenRequest[];
  urgentOpenTotal: number;
}
export interface ReportOptions {
  departments: { id: string; name: string }[];
  categories: { id: string; name: string; departmentId: string }[];
  regions: { id: string; name: string }[];
  districts: { name: string }[];
}
