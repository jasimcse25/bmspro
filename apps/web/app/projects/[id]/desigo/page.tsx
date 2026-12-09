import WorkspaceItemsPage from "@/components/workspace-items-page";

/**
 * Desigo CC workspace (API_SPECIFICATION §22.2). Offline workspace
 * only — no live Desigo CC connection.
 */
export default function DesigoPage({ params }: { params: Promise<{ id: string }> }) {
  return (
    <WorkspaceItemsPage
      kind="desigo"
      note="Offline workspace only — no live Desigo CC connection. Items are organised from imports and manual entry; no device is contacted."
      params={params}
      subtitle="Desigo CC project data, organised as items"
      title="Desigo CC workspace"
    />
  );
}
