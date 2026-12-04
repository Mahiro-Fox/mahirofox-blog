/**
 * 主线程与 Worker 之间的通用消息结构。
 * 进度统一使用 0–1 的 ratio，具体阶段名由各业务自行约定。
 */

export interface WorkerRequestMessage {
  id: string;
}

export interface WorkerProgressMessage {
  id: string;
  type: 'progress';
  progress: number;
  stage?: string;
}

export interface WorkerResultMessage<TResult> {
  id: string;
  type: 'result';
  result: TResult;
}

export interface WorkerErrorMessage {
  id: string;
  type: 'error';
  code?: string;
  message: string;
}

export type WorkerResponseMessage<TResult> =
  | WorkerProgressMessage
  | WorkerResultMessage<TResult>
  | WorkerErrorMessage;
