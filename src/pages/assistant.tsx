import { useSearchParams } from "react-router";
import { healthSchema } from "../../shared/schemas.ts";
import { Conversation } from "../components/assistant.tsx";
import { Loaded, PageHeader } from "../components/ui.tsx";
import { useResource } from "../lib/api.ts";
import { useTitle } from "../lib/hooks.ts";

const SUGGESTIONS = [
  "Which products should I reorder this week?", "Which products may stock out within the next seven days?", "Show products with excess inventory.", "Which A-class products require attention?",
  "What happens if supplier lead times increase by 5 days?", "Which products have unstable demand?", "Draft a purchase order for Aldermoor Textiles",
];

export default function AssistantPage() {
  useTitle("AI Inventory Assistant");
  const [params] = useSearchParams();
  const health = useResource("/health", healthSchema);
  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader title="AI Inventory Assistant">
        {health.data?.assistant === "claude"
          ? "Claude picks from seven inventory tools and answers from what they return. Open any step to see the call."
          : "Answers come from seven inventory tools running on live data. This installation has no language model connected, so questions are matched by rules and every answer says so."}
      </PageHeader>
      <Loaded resource={health}>{(data) => <Conversation suggestions={SUGGESTIONS} first={params.get("ask")} today={data.businessDate} />}</Loaded>
    </div>
  );
}
