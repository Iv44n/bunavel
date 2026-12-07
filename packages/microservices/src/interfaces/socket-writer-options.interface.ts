/** Limits and callbacks of the TCP transport's SocketWriter. */
export interface SocketWriterOptions {
  /** Bytes buffered for the peer beyond which the connection is dropped. 0: no limit. */
  maxSendBuffer?: number;
  /** Bytes buffered beyond which the writer is backlogged. */
  highWaterMark?: number;
  /** The buffer passed maxSendBuffer: the writer is closed; drop the connection. */
  onOverflow?: (bytes: number) => void;
  /** The writer stopped being backlogged. */
  onWritable?: () => void;
}
