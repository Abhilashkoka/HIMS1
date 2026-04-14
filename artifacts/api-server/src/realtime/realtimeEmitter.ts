import { EventEmitter } from "events";

class RealtimeEmitter extends EventEmitter {
  constructor() {
    super();
    this.setMaxListeners(100);
  }

  emitChange(eventName: string, payload: Record<string, any>) {
    this.emit(eventName, {
      ...payload,
      timestamp: new Date().toISOString(),
    });
  }
}

const emitter = new RealtimeEmitter();
export default emitter;
