// The parts of the Obsidian API that the services use, for running under Node.
export const notices = [];

export class Notice {
  constructor(message) {
    notices.push(message);
    this.noticeEl = { addEventListener() {} };
  }
  hide() {}
}

// Answers the delete confirmation. Tests replace it to decline.
export const modalAnswer = { confirm: true, asked: [] };

export class Modal {
  constructor(app) {
    this.app = app;
  }
  open() {
    modalAnswer.asked.push(this.pending);
    this.finish(modalAnswer.confirm);
  }
  close() {}
}

export class FileSystemAdapter {}
export class Setting {}
export const Platform = { isDesktopApp: false };
