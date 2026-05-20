/**
 * 执行前破坏性操作确认：按后端类型集中配置，便于后续接入 MongoDB、Elastic 等。
 * 在 db.html 中需先于 db.js 加载。
 */
(function (global) {
  'use strict';

  var CONFIG = {
    sql: {
      /** 在语句中做 \b 词边界匹配（大小写不敏感） */
      keywords: [
        'DELETE',
        'UPDATE',
        'DROP',
        'TRUNCATE',
        'ALTER',
        'REPLACE',
        'RENAME'
      ],
      buildMessage: function (keywords) {
        return (
          '⚠️ 检测到危险操作\n\n' +
          '该 SQL 包含可能修改或删除数据的操作（' +
          keywords.join('、') +
          '）\n\n' +
          '确定要执行吗？'
        );
      }
    },
    redis: {
      /** 行首第一个 token 为命令名（大写匹配） */
      destructiveCommands: [
        'DEL',
        'UNLINK',
        'FLUSHALL',
        'FLUSHDB',
        'SHUTDOWN',
        'SWAPDB',
        'MIGRATE',
        'RESTORE',
        'RENAME',
        'RENAMENX',
        'SPOP',
        'COPY',
        'MOVE',
        'SLAVEOF',
        'REPLICAOF',
        // 下面这些不"删数据"，但会阻塞 Redis 单线程服务（生产环境反模式）：
        // KEYS    O(N) 全量扫描，几十万 key 起就足以让其它客户端超时；
        // FLUSHDB / FLUSHALL 已经在上面，但仍保留；
        // DEBUG / WAIT / CLUSTER 之类酌情可以再补。建议用 SCAN 替换 KEYS。
        'KEYS'
      ],
      /** 前两 token 联合判断（均大写），如 CONFIG SET、MEMORY PURGE */
      destructivePairs: [
        ['CONFIG', 'SET'],
        ['CONFIG', 'RESETSTAT'],
        ['CONFIG', 'REWRITE'],
        ['SCRIPT', 'FLUSH'],
        ['SCRIPT', 'KILL'],
        ['ACL', 'SETUSER'],
        ['ACL', 'DELUSER'],
        ['ACL', 'LOAD'],
        ['CLIENT', 'KILL'],
        ['MODULE', 'UNLOAD'],
        ['MEMORY', 'PURGE'],
        ['FUNCTION', 'FLUSH'],
        ['FUNCTION', 'DELETE'],
        ['LATENCY', 'RESET'],
        ['DEBUG', 'SEGFAULT']
      ],
      buildMessage: function (commands, pairs) {
        var pairStr = pairs
          .map(function (p) {
            return p[0] + ' ' + p[1];
          })
          .join('、');
        return (
          '⚠️ 检测到高风险操作\n\n' +
          '该 Redis 命令可能：删除数据 / 清空库 / 改变服务状态，' +
          '或者 阻塞单线程服务（如 KEYS 在大 keyspace 下会拖垮整个实例，' +
          '生产环境请改用 SCAN）。\n\n' +
          '涉及命令包括：' +
          commands.slice(0, 8).join('、') +
          '... 以及 ' +
          pairStr +
          '。\n\n' +
          '确定要执行吗？'
        );
      }
    }
  };

  var _sqlRe = null;
  function getSqlPattern() {
    if (!_sqlRe) {
      _sqlRe = new RegExp('\\b(' + CONFIG.sql.keywords.join('|') + ')\\b', 'i');
    }
    return _sqlRe;
  }

  function needsConfirmSql(text) {
    return getSqlPattern().test(text);
  }

  var _redisSingle = null;
  var _redisPair = null;
  function buildRedisLookups() {
    if (_redisSingle) return;
    _redisSingle = {};
    CONFIG.redis.destructiveCommands.forEach(function (c) {
      _redisSingle[c.toUpperCase()] = true;
    });
    _redisPair = {};
    CONFIG.redis.destructivePairs.forEach(function (p) {
      _redisPair[p[0].toUpperCase() + '\0' + p[1].toUpperCase()] = true;
    });
  }

  function needsConfirmRedis(text) {
    buildRedisLookups();
    var lines = text.split(/\r?\n/);
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i].trim();
      if (!line) continue;
      var parts = line.split(/\s+/);
      if (parts.length === 0) continue;
      var c0 = parts[0].toUpperCase();
      if (parts.length >= 2) {
        var pairKey = c0 + '\0' + parts[1].toUpperCase();
        if (_redisPair[pairKey]) return true;
      }
      if (_redisSingle[c0]) return true;
    }
    return false;
  }

  var _messages = null;
  function getMessages() {
    if (_messages) return _messages;
    _messages = {
      sql: CONFIG.sql.buildMessage(CONFIG.sql.keywords),
      redis: CONFIG.redis.buildMessage(
        CONFIG.redis.destructiveCommands,
        CONFIG.redis.destructivePairs
      )
    };
    return _messages;
  }

  /**
   * @param {'sql'|'redis'|string} backend — 非 redis 均按 SQL 规则处理（mysql、pgsql 等）
   * @param {string} text
   * @returns {boolean}
   */
  function needsConfirm(backend, text) {
    if (!text || typeof text !== 'string') return false;
    var t = text.trim();
    if (!t) return false;
    if (backend === 'redis') return needsConfirmRedis(t);
    return needsConfirmSql(t);
  }

  function getMessage(backend) {
    var m = getMessages();
    if (backend === 'redis') return m.redis;
    return m.sql;
  }

  global.QueryDestructiveConfirm = {
    needsConfirm: needsConfirm,
    getMessage: getMessage,
    /** 供测试或将来 UI 展示规则用 */
    _config: CONFIG
  };
})(typeof globalThis !== 'undefined' ? globalThis : window);
