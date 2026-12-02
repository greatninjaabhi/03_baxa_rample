import { Icon } from "./Icon";
import { Submit } from "./Submit";
import { Form } from "@/components/Form";

/** "Happy with the plan?": approve this version and Rample makes the video. */
export function ApproveGate({ projectId, version }: { projectId: string; version: number }) {
  return (
    <Form action="approveAction" className="stack">
      <input type="hidden" name="project_id" value={projectId} />
      <input type="hidden" name="version" value={version} />
      <p className="small muted" style={{ margin: 0 }}>Rample brings each scene to life with AI video, adds the voice, music and words, then shows you the finished video before anything is posted.</p>
      <Submit className="primary lg block" confirm="Approve this plan and make the video?">
        <Icon name="bolt" size="sm" /> Approve &amp; make the video
      </Submit>
      <p className="small muted" style={{ margin: 0 }}>Busy scenes, like lots of people moving or pouring liquids, can come out looking odd. You can redo any single scene afterwards.</p>
    </Form>
  );
}
