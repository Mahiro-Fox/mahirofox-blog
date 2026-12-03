package service

import (
	"fmt"
	"testing"
	"time"

	"mahirofox-blog/backend-go/internal/model"
)

func TestTTLCacheExpires(t *testing.T) {
	c := newTTLCache[string, int](10 * time.Millisecond)
	c.Set("a", 1)

	if got, ok := c.Get("a"); !ok || got != 1 {
		t.Fatalf("Get() = %d, %v; want 1, true", got, ok)
	}

	time.Sleep(20 * time.Millisecond)
	if _, ok := c.Get("a"); ok {
		t.Fatal("Get() after ttl = hit, want miss")
	}
}

func TestTTLCacheEvictsExpiredBeforeOverflow(t *testing.T) {
	c := newTTLCache[string, int](10 * time.Millisecond)

	c.mu.Lock()
	for i := 0; i < ttlCacheMaxEntries; i++ {
		// 直接写入已过期项，模拟长期未访问的旧 key
		c.m[fmt.Sprintf("old-%d", i)] = cacheEntry[int]{value: i, expiresAt: time.Now().Add(-time.Second)}
	}
	c.mu.Unlock()

	c.Set("fresh", 1)

	c.mu.Lock()
	size := len(c.m)
	c.mu.Unlock()
	if size != 1 {
		t.Fatalf("cache size after expiry prune = %d, want 1", size)
	}
	if got, ok := c.Get("fresh"); !ok || got != 1 {
		t.Fatalf("Get(fresh) = %d, %v; want 1, true", got, ok)
	}
}

func TestTTLCacheCapacityBounded(t *testing.T) {
	c := newTTLCache[int, int](time.Hour)
	for i := 0; i < ttlCacheMaxEntries+100; i++ {
		c.Set(i, i)
	}

	c.mu.Lock()
	size := len(c.m)
	c.mu.Unlock()
	if size > ttlCacheMaxEntries {
		t.Fatalf("cache size = %d, want <= %d", size, ttlCacheMaxEntries)
	}
	if size == 0 {
		t.Fatal("cache unexpectedly empty")
	}
}

func TestGeoCacheCapacityBounded(t *testing.T) {
	geoCacheState.mu.Lock()
	geoCacheState.m = map[string]geoCacheEntry{}
	geoCacheState.mu.Unlock()

	now := time.Now()
	for i := 0; i < geoCacheMaxEntries+50; i++ {
		setGeoCache(fmt.Sprintf("10.0.%d.%d", i/256, i%256), model.AnalyticsLocation{}, now)
	}

	geoCacheState.mu.Lock()
	size := len(geoCacheState.m)
	geoCacheState.mu.Unlock()
	if size > geoCacheMaxEntries {
		t.Fatalf("geo cache size = %d, want <= %d", size, geoCacheMaxEntries)
	}
}

func TestGeoCachePrunesExpired(t *testing.T) {
	geoCacheState.mu.Lock()
	geoCacheState.m = map[string]geoCacheEntry{}
	for i := 0; i < geoCacheMaxEntries; i++ {
		geoCacheState.m[fmt.Sprintf("stale-%d", i)] = geoCacheEntry{
			loc: model.AnalyticsLocation{},
			at:  time.Now().Add(-geoCacheTTL - time.Minute),
		}
	}
	geoCacheState.mu.Unlock()

	setGeoCache("fresh", model.AnalyticsLocation{Country: "中国"}, time.Now())

	geoCacheState.mu.Lock()
	size := len(geoCacheState.m)
	_, hasFresh := geoCacheState.m["fresh"]
	geoCacheState.mu.Unlock()
	if size != 1 || !hasFresh {
		t.Fatalf("geo cache size = %d, hasFresh = %v; want 1, true", size, hasFresh)
	}
}
