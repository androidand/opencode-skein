import { useRenderer } from "@opentui/solid"
import { attachWorker, workerName, type SkeinWorker } from "../local/skein-workers"
import { useDialog } from "../ui/dialog"
import { DialogSelect } from "../ui/dialog-select"
import { useToast } from "../ui/toast"

export function DialogSkeinWorker(props: { workers: SkeinWorker[]; onUseModel: () => void }) {
  const dialog = useDialog()
  const renderer = useRenderer()
  const toast = useToast()

  return (
    <DialogSelect<string>
      title="A skein worker is using this host"
      options={[
        ...props.workers
          .filter((worker) => worker.attachable)
          .map((worker) => ({
            value: worker.id,
            title: `Attach to ${workerName(worker)}`,
            description: `${worker.model} · what you type goes to the worker`,
            onSelect() {
              dialog.clear()
              attachWorker(worker.id, renderer).catch((error: Error) =>
                toast.show({ variant: "error", title: "Could not attach", message: error.message }),
              )
            },
          })),
        { value: "", title: "Use this model anyway", onSelect: props.onUseModel },
      ]}
    />
  )
}
