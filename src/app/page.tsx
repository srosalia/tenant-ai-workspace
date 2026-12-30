import { WorkspaceApp } from "@/components/WorkspaceApp";
import { SignIn } from "@/components/SignIn";
import { demoMode, publicConfig } from "@/lib/supabase";

export const dynamic = "force-dynamic";

export default function HomePage() {
  if (demoMode()) return <WorkspaceApp />;
  return <SignIn config={publicConfig()} />;
}
