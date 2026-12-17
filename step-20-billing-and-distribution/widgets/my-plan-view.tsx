// MyPlan: the screen for get_my_plan. It shows the company's plan and this
// month's usage, and (for owners and admins) a button that opens the upgrade
// page OUTSIDE the chat with app.openLink. There is NO checkout in this page:
// no card field, no price form. Payment happens only on Stripe's own page,
// and the server checks the plan on every call whatever this page shows.

import { type WidgetState, Styles } from "./shared";

export type PlanData = {
  plan: string;
  plan_title: string;
  month: string;
  units_used: number;
  units_limit: number;
  units_left: number;
  upgrade_url: string | null;
  can_upgrade: boolean;
};

export function MyPlan({ app, data, error }: WidgetState<PlanData>) {
  if (error) return (<><Styles /><p className="error">{error}</p></>);
  if (!data) return (<><Styles /><p className="muted">Loading your plan...</p></>);
  const share = data.units_limit > 0 ? Math.min(100, Math.round((data.units_used / data.units_limit) * 100)) : 0;
  return (
    <>
      <Styles />
      <h2>{data.plan_title} plan</h2>
      <p>
        {data.units_used} of {data.units_limit} units used in {data.month} ({data.units_left} left)
      </p>
      <div style={{ background: "var(--color-background-secondary, #eee)", borderRadius: 4, height: 10 }}>
        <div style={{ width: `${share}%`, height: 10, borderRadius: 4, background: share >= 90 ? "#b00020" : "var(--color-text-primary, #333)" }} />
      </div>
      {data.can_upgrade && data.upgrade_url ? (
        <p>
          <button onClick={() => app?.openLink({ url: data.upgrade_url! })}>Upgrade (opens outside the chat)</button>
        </p>
      ) : null}
    </>
  );
}