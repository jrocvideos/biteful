import { CheckCircle2, CircleSlash2, ShieldCheck } from 'lucide-react';

export type DriverAccountStatus = 'activated' | 'deactivated';
export type DriverAppealStatus = 'pending' | 'approved' | 'rejected';

interface DriverAccountStatusProps {
  status: DriverAccountStatus;
  driverId?: string;
  reason?: string;
  effectiveAt?: string;
  appealStatus?: DriverAppealStatus;
  managedTestOnly?: boolean;
}

const appealLabels: Record<DriverAppealStatus, string> = {
  pending: 'Under review',
  approved: 'Approved',
  rejected: 'Rejected',
};

function formatEffectiveDate(value?: string) {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: 'long',
    timeStyle: 'short',
  }).format(date);
}

export function DriverAccountStatus({
  status,
  driverId,
  reason,
  effectiveAt,
  appealStatus,
  managedTestOnly = false,
}: DriverAccountStatusProps) {
  const activated = status === 'activated';
  const formattedEffectiveDate = formatEffectiveDate(effectiveAt);

  return (
    <section
      aria-labelledby="driver-account-status-title"
      data-account-status={status}
      className={`rounded-2xl border p-5 sm:p-6 ${
        activated
          ? 'border-emerald-700/70 bg-emerald-950/30'
          : 'border-red-800 bg-red-950/25'
      }`}
    >
      <div className="flex items-start gap-4">
        <div
          className={`flex h-12 w-12 flex-shrink-0 items-center justify-center rounded-full ${
            activated ? 'bg-emerald-500/15 text-emerald-400' : 'bg-red-500/15 text-red-400'
          }`}
        >
          {activated ? <CheckCircle2 className="h-7 w-7" /> : <CircleSlash2 className="h-7 w-7" />}
        </div>
        <div className="min-w-0">
          <p className="text-sm font-medium text-slate-400">Account status</p>
          <h1
            id="driver-account-status-title"
            className={`mt-1 text-3xl font-bold tracking-tight ${
              activated ? 'text-emerald-300' : 'text-red-300'
            }`}
          >
            {activated ? 'Activated' : 'Deactivated'}
          </h1>
        </div>
      </div>

      {activated ? (
        <>
          <p className="mt-5 leading-6 text-slate-300">
            {managedTestOnly
              ? 'Your driver account is activated. Shop + Deliver controls below are restricted to managed-test orders.'
              : 'Your driver account is activated. You can go online and receive delivery offers.'}
          </p>
          <dl className="mt-5 grid gap-3 sm:grid-cols-2">
            <div className="rounded-xl border border-emerald-800/60 bg-slate-900/50 p-4">
              <dt className="text-sm text-slate-400">Delivery access</dt>
              <dd className="mt-1 font-semibold text-emerald-300">{managedTestOnly ? 'Managed test only' : 'Enabled'}</dd>
            </div>
            <div className="rounded-xl border border-emerald-800/60 bg-slate-900/50 p-4">
              <dt className="text-sm text-slate-400">Driver offers</dt>
              <dd className="mt-1 font-semibold text-emerald-300">{managedTestOnly ? 'No live offers' : 'Available when online'}</dd>
            </div>
          </dl>
        </>
      ) : (
        <>
          <p className="mt-5 leading-6 text-slate-200">
            {reason || 'Your driver account access has been restricted. Contact Boufet driver support for the specific reason and available next steps.'}
          </p>
          <dl className="mt-5 grid gap-3 sm:grid-cols-2">
            {formattedEffectiveDate && (
              <div className="rounded-xl border border-slate-700 bg-slate-900/60 p-4">
                <dt className="text-sm text-slate-400">Effective</dt>
                <dd className="mt-1 font-semibold text-slate-100">{formattedEffectiveDate}</dd>
              </div>
            )}
            <div className="rounded-xl border border-slate-700 bg-slate-900/60 p-4">
              <dt className="text-sm text-slate-400">Appeal status</dt>
              <dd className={`mt-1 font-semibold ${appealStatus === 'rejected' ? 'text-red-300' : 'text-slate-100'}`}>
                {appealStatus ? appealLabels[appealStatus] : 'Not submitted'}
              </dd>
            </div>
            {driverId && (
              <div className="rounded-xl border border-slate-700 bg-slate-900/60 p-4 sm:col-span-2">
                <dt className="text-sm text-slate-400">Driver ID</dt>
                <dd className="mt-1 break-all font-mono text-sm text-slate-100">{driverId}</dd>
              </div>
            )}
          </dl>
          <div className="mt-5 rounded-xl border border-slate-700 bg-slate-900/60 p-4">
            <div className="flex items-center gap-2 font-semibold text-slate-100">
              <ShieldCheck className="h-5 w-5 text-slate-400" />
              What this means
            </div>
            <ul className="mt-3 list-disc space-y-2 pl-5 text-sm leading-6 text-slate-300">
              <li>You cannot go online or receive new delivery offers.</li>
              <li>New deliveries cannot be accepted from this dashboard.</li>
              <li>Use your Boufet driver support channel to ask about the decision or appeal process.</li>
            </ul>
          </div>
        </>
      )}
    </section>
  );
}
