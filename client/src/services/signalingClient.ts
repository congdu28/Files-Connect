import type { DeviceType, ServerSignalMessage } from '../types';

export interface HelloProfile {
  displayName: string;
  deviceType: DeviceType;
  os: string;
  browser: string;
  room?: string | null;
}

type SignalListener = (msg: ServerSignalMessage) => void;
type StatusListener = (connected: boolean) => void;

export class SignalingClient {
  private ws: WebSocket | null = null;
  private reconnectTimer: number | null = null;
  private backoffMs = 800;
  private disposed = false;
  private profile: HelloProfile;
  private messageListeners = new Set<SignalListener>();
  private statusListeners = new Set<StatusListener>();

  constructor(initialProfile: HelloProfile) {
    this.profile = initialProfile;
  }

  connect(): void {
    if (this.disposed) return;
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
      return;
    }

    const wsProtocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = `${wsProtocol}//${window.location.host}/ws`;
    const ws = new WebSocket(wsUrl);
    this.ws = ws;

    ws.addEventListener('open', () => {
      this.backoffMs = 800;
      this.emitStatus(true);
      this.send({
        type: 'hello',
        ...this.profile
      });
    });

    ws.addEventListener('message', (event) => {
      try {
        const msg = JSON.parse(String(event.data)) as ServerSignalMessage;
        for (const listener of this.messageListeners) {
          listener(msg);
        }
      } catch {
        // ignore malformed packets
      }
    });

    ws.addEventListener('close', () => {
      this.ws = null;
      this.emitStatus(false);
      this.scheduleReconnect();
    });

    ws.addEventListener('error', () => {
      ws.close();
    });
  }

  private scheduleReconnect(): void {
    if (this.disposed || this.reconnectTimer !== null) return;
    const delay = this.backoffMs;
    this.backoffMs = Math.min(this.backoffMs * 1.6, 8000);
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, delay);
  }

  updateProfile(next: Partial<HelloProfile>): void {
    this.profile = { ...this.profile, ...next };
    if (next.displayName !== undefined) {
      this.send({ type: 'update-profile', displayName: this.profile.displayName });
    }
  }

  joinRoom(roomCode: string): void {
    const clean = roomCode.trim().toUpperCase();
    this.profile = { ...this.profile, room: clean };
    this.send({ type: 'join-room', room: clean });
  }

  leaveRoom(): void {
    this.profile = { ...this.profile, room: null };
    this.send({ type: 'leave-room' });
  }

  send(payload: Record<string, unknown>): boolean {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(payload));
      return true;
    }
    return false;
  }

  onMessage(listener: SignalListener): () => void {
    this.messageListeners.add(listener);
    return () => {
      this.messageListeners.delete(listener);
    };
  }

  onStatus(listener: StatusListener): () => void {
    this.statusListeners.add(listener);
    return () => {
      this.statusListeners.delete(listener);
    };
  }

  private emitStatus(connected: boolean): void {
    for (const listener of this.statusListeners) {
      listener(connected);
    }
  }

  dispose(): void {
    this.disposed = true;
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
  }
}
