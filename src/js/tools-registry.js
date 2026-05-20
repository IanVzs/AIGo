class ToolsRegistry {
  static tools = new Map();
  
  static register(tool) {
    this.tools.set(tool.id, tool);
  }
  
  static getTool(id) {
    return this.tools.get(id);
  }
  
  static getAllTools() {
    return Array.from(this.tools.values());
  }
  
  static getToolsByCategory(category) {
    return this.getAllTools().filter(tool => tool.category === category);
  }
}

window.ToolsRegistry = ToolsRegistry;