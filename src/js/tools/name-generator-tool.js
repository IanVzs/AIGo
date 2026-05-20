class NameGeneratorTool extends BaseTool {
  constructor() {
    super({
      id: 'name-generator',
      title: '名字生成器',
      description: '生成中文和外国名字',
      category: '生成器',
      icon: '📛',
      render: () => this.renderUI(),
      onOpen: () => this.init()
    });
  }
  
  static chineseSurnames = ['王', '李', '张', '刘', '陈', '杨', '赵', '黄', '周', '吴', '徐', '孙', '胡', '朱', '高', '林', '何', '郭', '马', '罗', '梁', '宋', '郑', '谢', '韩', '唐', '冯', '于', '董', '萧', '程', '曹', '袁', '邓', '许', '傅', '沈', '曾', '彭', '吕', '苏', '卢', '蒋', '蔡', '贾', '丁', '魏', '薛', '叶', '阎'];
  
  static chineseMaleNames = ['伟', '强', '磊', '洋', '勇', '军', '杰', '涛', '明', '辉', '鹏', '华', '飞', '刚', '超', '波', '平', '健', '志', '俊', '峰', '浩', '宇', '亮', '斌', '健', '俊', '磊', '洋', '勇'];
  
  static chineseFemaleNames = ['芳', '娜', '敏', '静', '丽', '艳', '娟', '霞', '秀', '玲', '桂', '英', '华', '慧', '巧', '美', '婷', '琳', '雪', '梅', '萍', '欣', '怡', '洁', '莹', '倩', '颖', '蕾', '薇', '璐'];
  
  static englishMaleFirstNames = ['James', 'John', 'Robert', 'Michael', 'William', 'David', 'Richard', 'Joseph', 'Thomas', 'Christopher', 'Daniel', 'Matthew', 'Anthony', 'Mark', 'Steven', 'Paul', 'Andrew', 'Joshua', 'Kenneth', 'Kevin'];
  
  static englishFemaleFirstNames = ['Mary', 'Patricia', 'Jennifer', 'Linda', 'Elizabeth', 'Barbara', 'Susan', 'Jessica', 'Sarah', 'Karen', 'Lisa', 'Nancy', 'Betty', 'Margaret', 'Sandra', 'Ashley', 'Kimberly', 'Emily', 'Donna', 'Michelle'];
  
  static englishLastNames = ['Smith', 'Johnson', 'Williams', 'Brown', 'Jones', 'Garcia', 'Miller', 'Davis', 'Rodriguez', 'Martinez', 'Hernandez', 'Lopez', 'Gonzalez', 'Wilson', 'Anderson', 'Thomas', 'Taylor', 'Moore', 'Jackson', 'Martin'];
  
  renderUI() {
    return `
      <style>
        .name-gen-container { display: grid; gap: 12px; }
        .name-gen-section { background: var(--bg-tertiary); border-radius: 6px; padding: 12px; }
        .section-title { font-size: 12px; font-weight: 600; color: var(--text-primary); margin-bottom: 8px; display: flex; align-items: center; gap: 6px; }
        .options-row { display: flex; gap: 10px; flex-wrap: wrap; margin: 10px 0; align-items: center; }
        .option-group { display: flex; flex-direction: column; gap: 4px; }
        .option-label { font-size: 11px; color: var(--text-secondary); font-weight: 500; }
        .option-input { padding: 6px 8px; font-size: 11px; border: 1px solid var(--border-color); border-radius: 4px; background: var(--bg-secondary); color: var(--text-primary); min-width: 100px; }
        .btn { padding: 10px 20px; font-size: 12px; font-weight: 500; border: none; border-radius: 4px; cursor: pointer; background: var(--accent-primary); color: white; transition: background-color 0.2s, color 0.2s, border-color 0.2s; }
        .btn:hover { background: var(--accent-secondary); }
        .btn-secondary { background: var(--bg-secondary); border: 1px solid var(--border-color); color: var(--text-secondary); }
        .btn-secondary:hover { border-color: var(--accent-primary); color: var(--accent-primary); }
        .action-buttons { display: flex; gap: 8px; flex-wrap: wrap; }
        .results-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(140px, 1fr)); gap: 8px; margin-top: 10px; }
        .name-card { background: var(--bg-secondary); border: 1px solid var(--border-color); border-radius: 6px; padding: 10px; text-align: center; cursor: pointer; transition: background-color 0.2s, color 0.2s, border-color 0.2s; }
        .name-card:hover { border-color: var(--accent-primary); transform: translateY(-2px); }
        .name-text { font-size: 14px; font-weight: 500; color: var(--text-primary); margin-bottom: 4px; }
        .name-gender { font-size: 10px; color: var(--text-muted); }
        .name-gender.male { color: #3498db; }
        .name-gender.female { color: #e91e63; }
        .history-section { margin-top: 10px; }
        .history-list { display: flex; flex-wrap: wrap; gap: 6px; }
        .history-item { padding: 4px 10px; font-size: 11px; background: var(--bg-secondary); border: 1px solid var(--border-color); border-radius: 12px; color: var(--text-secondary); cursor: pointer; }
        .history-item:hover { border-color: var(--accent-primary); }
        .tab-buttons { display: flex; gap: 4px; margin-bottom: 10px; }
        .tab-btn { padding: 6px 14px; font-size: 11px; border: 1px solid var(--border-color); border-radius: 4px; background: var(--bg-secondary); color: var(--text-secondary); cursor: pointer; transition: background-color 0.2s, color 0.2s, border-color 0.2s; }
        .tab-btn.active { background: var(--accent-primary); border-color: var(--accent-primary); color: white; }
        .tab-btn:hover:not(.active) { border-color: var(--accent-primary); }
      </style>
      
      <div class="name-gen-container">
        <div class="name-gen-section">
          <div class="section-title"><span>⚙️</span><span>生成选项</span></div>
          
          <div class="tab-buttons">
            <button class="tab-btn active" onclick="NameGeneratorTool.setType('chinese')" id="tab-chinese">中文名</button>
            <button class="tab-btn" onclick="NameGeneratorTool.setType('english')" id="tab-english">英文名</button>
          </div>
          
          <div class="options-row">
            <div class="option-group">
              <label class="option-label">性别</label>
              <select class="option-input" id="genderSelect">
                <option value="random">随机</option>
                <option value="male">男</option>
                <option value="female">女</option>
              </select>
            </div>
            <div class="option-group">
              <label class="option-label">生成数量</label>
              <select class="option-input" id="countSelect">
                <option value="5">5个</option>
                <option value="10" selected>10个</option>
                <option value="20">20个</option>
              </select>
            </div>
          </div>
          
          <div class="action-buttons">
            <button class="btn" onclick="NameGeneratorTool.generate()">生成名字</button>
            <button class="btn btn-secondary" onclick="NameGeneratorTool.copyAll()">复制全部</button>
          </div>
        </div>
        
        <div class="name-gen-section">
          <div class="section-title"><span>📋</span><span>生成结果</span></div>
          <div class="results-grid" id="resultsGrid">
            <div style="color: var(--text-muted); font-size: 12px; padding: 20px; text-align: center; grid-column: 1/-1;">点击生成按钮开始</div>
          </div>
        </div>
        
        <div class="name-gen-section history-section">
          <div class="section-title"><span>📜</span><span>历史记录</span></div>
          <div class="history-list" id="historyList">
            <div style="color: var(--text-muted); font-size: 11px;">暂无历史记录</div>
          </div>
        </div>
      </div>
    `;
  }
  
  static currentType = 'chinese';
  static history = [];
  
  static setType(type) {
    document.querySelectorAll('.tab-btn').forEach(el => el.classList.remove('active'));
    document.getElementById('tab-' + type).classList.add('active');
    NameGeneratorTool.currentType = type;
  }
  
  static generate() {
    const gender = document.getElementById('genderSelect').value;
    const count = parseInt(document.getElementById('countSelect').value);
    const results = [];
    
    for (let i = 0; i < count; i++) {
      const actualGender = gender === 'random' ? (Math.random() > 0.5 ? 'male' : 'female') : gender;
      
      if (NameGeneratorTool.currentType === 'chinese') {
        results.push(NameGeneratorTool.generateChineseName(actualGender));
      } else {
        results.push(NameGeneratorTool.generateEnglishName(actualGender));
      }
    }
    
    NameGeneratorTool.displayResults(results);
    NameGeneratorTool.addToHistory(results);
  }
  
  static generateChineseName(gender) {
    const surname = NameGeneratorTool.chineseSurnames[Math.floor(Math.random() * NameGeneratorTool.chineseSurnames.length)];
    const names = gender === 'male' ? NameGeneratorTool.chineseMaleNames : NameGeneratorTool.chineseFemaleNames;
    const nameLength = Math.random() > 0.5 ? 1 : 2;
    let givenName = '';
    
    for (let i = 0; i < nameLength; i++) {
      givenName += names[Math.floor(Math.random() * names.length)];
    }
    
    return { name: surname + givenName, gender };
  }
  
  static generateEnglishName(gender) {
    const firstNames = gender === 'male' ? NameGeneratorTool.englishMaleFirstNames : NameGeneratorTool.englishFemaleFirstNames;
    const firstName = firstNames[Math.floor(Math.random() * firstNames.length)];
    const lastName = NameGeneratorTool.englishLastNames[Math.floor(Math.random() * NameGeneratorTool.englishLastNames.length)];
    
    return { name: firstName + ' ' + lastName, gender };
  }
  
  static displayResults(results) {
    const grid = document.getElementById('resultsGrid');
    grid.innerHTML = results.map(r => `
      <div class="name-card" onclick="NameGeneratorTool.copyName('${r.name}')">
        <div class="name-text">${r.name}</div>
        <div class="name-gender ${r.gender}">${r.gender === 'male' ? '♂ 男' : '♀ 女'}</div>
      </div>
    `).join('');
  }
  
  static addToHistory(results) {
    NameGeneratorTool.history = [...results.map(r => r.name), ...NameGeneratorTool.history].slice(0, 30);
    const list = document.getElementById('historyList');
    list.innerHTML = NameGeneratorTool.history.map(name => 
      `<span class="history-item" onclick="NameGeneratorTool.copyName('${name}')">${name}</span>`
    ).join('');
  }
  
  static copyName(name) {
    navigator.clipboard.writeText(name).then(() => {
      const toast = document.createElement('div');
      toast.textContent = '已复制: ' + name;
      toast.style.cssText = 'position:fixed;bottom:20px;left:50%;transform:translateX(-50%);background:var(--accent-primary);color:white;padding:8px 16px;border-radius:4px;font-size:12px;z-index:9999;';
      document.body.appendChild(toast);
      setTimeout(() => toast.remove(), 1500);
    });
  }
  
  static copyAll() {
    const cards = document.querySelectorAll('.name-text');
    if (cards.length === 0) return;
    const names = Array.from(cards).map(c => c.textContent).join('\n');
    navigator.clipboard.writeText(names).then(() => alert('已复制所有名字'));
  }
  
  init() {}
}

ToolsRegistry.register(new NameGeneratorTool());
