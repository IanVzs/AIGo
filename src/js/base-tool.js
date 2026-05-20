class BaseTool {
  constructor(config) {
    this.id = config.id;
    this.title = config.title;
    this.description = config.description;
    this.category = config.category;
    this.icon = config.icon;
    this.render = config.render;
    this.onOpen = config.onOpen;
    this.onClose = config.onClose;
  }
}

window.BaseTool = BaseTool;