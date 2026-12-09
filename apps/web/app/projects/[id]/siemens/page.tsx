import WorkspaceItemsPage from "@/components/workspace-items-page";

/**
 * Siemens workspace (API_SPECIFICATION §22.1). Offline workspace only
 * — no live Siemens ABT Site connection.
 */
export default function SiemensPage({ params }: { params: Promise<{ id: string }> }) {
  return (
    <WorkspaceItemsPage
      kind="siemens"
      note="Offline workspace only — no live Siemens ABT Site connection. Items are organised from imports and manual entry; no device is contacted."
      params={params}
      subtitle="Siemens project data, organised as items"
      title="Siemens workspace"
    />
  );
}
