import { WorkflowSignal } from 'bunavel/workflows';

/** Sent by a reviewer through `POST /orders/:id/approval`. */
export const Approval = new WorkflowSignal<{ approved: boolean }>('approval');
