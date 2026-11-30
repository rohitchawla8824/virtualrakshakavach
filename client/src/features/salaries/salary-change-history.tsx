import { Panel } from '@/components/ui/primitives';
import { formatSalaryDate, type SalaryCompensation } from './salary-compensation';

export function SalaryChangeHistory({
  changes,
  money,
}: {
  changes: SalaryCompensation['salaryChanges'];
  money: (paise: number) => string;
}) {
  return (
    <Panel className="space-y-3 p-4">
      <h2 className="font-semibold">Salary change history</h2>
      {changes.length ? (
        <ol className="divide-y divide-slate-100">
          {changes.map((change, index) => (
            <li key={changes.length - index} className="space-y-1 py-3 text-sm">
              <p className="font-semibold">
                {change.previousSalaryPaise === null
                  ? 'First salary'
                  : money(change.previousSalaryPaise)}
                {' → '}
                {money(change.monthlySalaryPaise)}
              </p>
              <p>
                Effective {formatSalaryDate(change.effectiveDate)} · Changed{' '}
                {formatSalaryDate(change.changedAt)}
              </p>
              <p className="break-words text-slate-500">Changed by Admin {change.changedBy}</p>
              {change.reason && <p className="break-words">{change.reason}</p>}
            </li>
          ))}
        </ol>
      ) : (
        <p className="text-sm text-slate-500">No effective-dated salary changes recorded.</p>
      )}
    </Panel>
  );
}
