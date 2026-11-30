// Package ratelimit 提供固定窗口限流：优先 Redis（多实例共享计数），
// Redis 不可用时回退到进程内计数，保证功能始终可用。
package ratelimit

import (
	"context"
	"log"
	"sync"
	"time"

	"github.com/redis/go-redis/v9"
)

// Result 一次限流判定结果
type Result struct {
	Allowed    bool
	RetryAfter time.Duration
}

// incrScript 原子执行「计数 + 首次设置过期」，并返回当前计数与剩余毫秒
var incrScript = redis.NewScript(`
local current = redis.call('INCR', KEYS[1])
if current == 1 then
  redis.call('PEXPIRE', KEYS[1], ARGV[1])
end
return {current, redis.call('PTTL', KEYS[1])}
`)

// Allow 判断 key 在 window 窗口内是否还能放行 max 次
func Allow(ctx context.Context, client *redis.Client, key string, max int, window time.Duration) Result {
	if client != nil {
		values, err := incrScript.
			Run(ctx, client, []string{"ratelimit:" + key}, window.Milliseconds()).
			Int64Slice()
		if err == nil && len(values) >= 2 {
			if values[0] <= int64(max) {
				return Result{Allowed: true}
			}
			retry := time.Duration(values[1]) * time.Millisecond
			if retry <= 0 {
				retry = window
			}
			return Result{Allowed: false, RetryAfter: retry}
		}
		if err != nil {
			log.Printf("[ratelimit] Redis 执行失败，回退进程内实现：%v", err)
		}
	}
	return allowLocal(key, max, window)
}

// localEntry 进程内计数（Redis 不可用时的兜底）
type localEntry struct {
	count    int
	expireAt time.Time
}

var localState = struct {
	mu sync.Mutex
	m  map[string]localEntry
}{m: map[string]localEntry{}}

// allowLocal 进程内固定窗口计数，语义与 Redis 分支保持一致
func allowLocal(key string, max int, window time.Duration) Result {
	now := time.Now()
	localState.mu.Lock()
	defer localState.mu.Unlock()

	// 超过阈值时顺带清理过期项，避免长期运行内存无限增长
	if len(localState.m) > 10000 {
		for k, e := range localState.m {
			if now.After(e.expireAt) {
				delete(localState.m, k)
			}
		}
	}

	e, ok := localState.m[key]
	if !ok || now.After(e.expireAt) {
		localState.m[key] = localEntry{count: 1, expireAt: now.Add(window)}
		return Result{Allowed: true}
	}
	if e.count >= max {
		return Result{Allowed: false, RetryAfter: e.expireAt.Sub(now)}
	}
	e.count++
	localState.m[key] = e
	return Result{Allowed: true}
}
