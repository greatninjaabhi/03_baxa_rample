"use client";
import { useState } from "react";
import { approveAction } from "@/app/actions";
import { Icon } from "./Icon";
import { Submit } from "./Submit";

/** Manual mode "Before you post": acknowledge the heads-up, then approve this version to render it. */
export function ApproveGate({ projectId, version }: { projectId: string; version: number }) {
  const [ack, setAck] = useState(false);
  return (
    <form action={approveAction} className="stack">
      <input type="hidden" name="project_id" value={projectId} />
      <input type="hidden" name="version" value={version} />
      <div className="heads-up">
        <div className="title"><Icon name="warning" /> Heads up</div>
        <p style={{ marginLeft: 0 }}>If you are working on more complex physics, such as multi-body interactions, fluid dynamics, or relativistic effects, the results may not turn out as expected.</p>
      </div>
      <label><input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} /> <strong>I acknowledge</strong></label>
      <hr className="sep" style={{ margin: "4px 0" }} />
      {ack ? (
        <Submit className="primary block" confirm={`Approve version ${version} and start rendering?`}>
          <Icon name="bolt" size="sm" /> Approve &amp; create video
        </Submit>
      ) : (
        <button type="button" className="primary block" disabled><Icon name="bolt" size="sm" /> Approve &amp; create video</button>
      )}
      <p className={ack ? "small form-note good" : "small form-note"} style={{ marginTop: 8 }}>
        {ack ? "Approving renders every shot with the best AI video model for it." : "Acknowledge the warning to continue."}
      </p>
    </form>
  );
}
