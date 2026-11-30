export type SalaryCompensation = {
  monthlySalaryPaise: number | null;
  effectiveDate: string | null;
  previousSalaryPaise: number | null;
  salaryChanges: {
    previousSalaryPaise: number | null;
    monthlySalaryPaise: number;
    effectiveDate: string;
    changedAt: string;
    changedBy: string;
    reason?: string;
  }[];
};

export function formatSalaryDate(value: string) {
  return new Intl.DateTimeFormat('en-IN', {
    dateStyle: 'medium',
    timeZone: 'Asia/Kolkata',
  }).format(new Date(value));
}
