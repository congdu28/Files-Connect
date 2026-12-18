export type DeviceType = 'mobile' | 'tablet' | 'desktop';

export type TransportMode = 'auto' | 'relay';

export type ActiveTransport = 'webrtc' | 'relay';

export interface PeerInfo {
  id: string;
  displayName: string;
  deviceType: DeviceType;
  os: string;
  browser: string;
  status?: 'online' | 'away';
}

export interface FileMeta {
  name: string;
  size: number;
  type: string;
}

export interface DownloadedFileLink {
  name: string;
  size: number;
  url: string;
  opfsFileName?: string;
}

export type TransferDirection = 'send' | 'receive';

export type TransferStatus =
  | 'waiting'
  | 'connecting'
  | 'transferring'
  | 'paused'
  | 'completed'
  | 'rejected'
  | 'cancelled'
  | 'error';

export interface TransferItem {
  id: string;
  peerId: string;
  peerName: string;
  direction: TransferDirection;
  files: FileMeta[];
  totalBytes: number;
  transferredBytes: number;
  speedBps: number;
  currentFileIndex: number;
  status: TransferStatus;
  transport: ActiveTransport;
  errorMessage?: string;
  downloadLinks: DownloadedFileLink[];
  createdAt: number;
  completedAt?: number;
}

export interface IncomingOffer {
  transferId: string;
  from: string;
  peerName: string;
  files: FileMeta[];
  totalBytes: number;
  preferredTransport: TransportMode;
}

export interface IncomingText {
  id: string;
  from: string;
  peerName: string;
  text: string;
  receivedAt: number;
}

export interface ServerLanAddress {
  address: string;
  interfaceName: string;
  preferred: boolean;
}

export interface ServerInfo {
  port: number;
  serverPort: number;
  lanAddresses: ServerLanAddress[];
  primaryLanIp: string | null;
  deploymentMode?: 'local' | 'vercel';
  maxRelayFileBytes?: number | null;
}

export type ServerSignalMessage =
  | {
      type: 'welcome';
      selfId: string;
      room: string;
      customRoom: string | null;
      peers: PeerInfo[];
    }
  | {
      type: 'room-changed';
      room: string;
      customRoom: string | null;
      peers: PeerInfo[];
    }
  | {
      type: 'peers-sync';
      room: string;
      customRoom: string | null;
      peers: PeerInfo[];
    }
  | { type: 'peer-joined'; peer: PeerInfo }
  | { type: 'peer-updated'; peer: PeerInfo }
  | { type: 'peer-left'; peerId: string }
  | {
      type: 'transfer-offer';
      from: string;
      transferId: string;
      files: FileMeta[];
      preferredTransport: TransportMode;
    }
  | {
      type: 'transfer-accept';
      from: string;
      transferId: string;
      transport: ActiveTransport;
    }
  | { type: 'transfer-reject'; from: string; transferId: string }
  | { type: 'transfer-cancel'; from: string; transferId: string }
  | { type: 'transfer-resume-request'; from: string; transferId: string }
  | {
      type: 'transfer-resume-ready';
      from: string;
      transferId: string;
      resumeIndex: number;
      resumeOffset: number;
    }
  | {
      type: 'transport-fallback';
      from: string;
      transferId: string;
      transport: ActiveTransport;
    }
  | {
      type: 'rtc-offer';
      from: string;
      transferId: string;
      sdp: RTCSessionDescriptionInit;
    }
  | {
      type: 'rtc-answer';
      from: string;
      transferId: string;
      sdp: RTCSessionDescriptionInit;
    }
  | {
      type: 'rtc-ice';
      from: string;
      transferId: string;
      candidate: RTCIceCandidateInit;
    }
  | { type: 'text-offer'; from: string; id: string; text: string }
  | { type: 'text-ack'; from: string; id: string }
  | { type: 'signal-queued'; to: string; transferId?: string; id?: string }
  | { type: 'pong'; ts: number }
  | { type: 'error'; message: string };
