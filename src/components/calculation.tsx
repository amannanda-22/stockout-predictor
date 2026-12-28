import type { Decision, Item, Policy } from "../../shared/inventory.ts";
import { count, percent } from "../lib/format.ts";

/** The order quantity, line by line. */
export function Calculation({ decision: d, inputs, policy }: { decision: Decision; inputs: Pick<Item, "onHand" | "packSize" | "moq">; policy: Policy }) {
  const cover = d.targetLevel - d.reorderPoint;
  const line = (label: string, value: string, strong = false) => (
    <tr className={strong ? "border-t border-line-strong font-semibold" : ""}>
      <th scope="row" className={`py-1.5 pr-4 text-left ${strong ? "" : "font-normal text-soft"}`}>{label}</th>
      <td className="num py-1.5 text-right whitespace-nowrap">{value}</td>
    </tr>
  );
  const needed = d.targetLevel - d.position;
  return (
    <table className="w-full text-sm">
      <caption className="sr-only">How the order quantity is calculated</caption>
      <tbody>
        {line(`Demand during the ${d.leadTimeDays}-day lead time`, count(d.leadTimeDemand))}
        {line(`Safety stock for ${percent(policy.serviceLevel, policy.serviceLevel * 100 % 1 ? 1 : 0)} service`, `+ ${count(d.safetyStock)}`)}
        {line("Reorder point", count(d.reorderPoint), true)}
        {line(`Demand for the ${policy.coverDays} days after that`, `+ ${count(cover)}`)}
        {line("Target stock level", count(d.targetLevel), true)}
        {line("In stock now", `− ${count(inputs.onHand)}`)}
        {line("Already on order", `− ${count(d.inboundQuantity)}`)}
        {d.orderQuantity > 0
          ? <>
              {line("Needed", count(needed), true)}
              {line(`Order, in packs of ${inputs.packSize} (minimum ${count(inputs.moq)})`, count(d.orderQuantity), true)}
            </>
          : line(`Order: none yet, because ${count(d.position)} is above the reorder point`, "0", true)}
      </tbody>
    </table>
  );
}
