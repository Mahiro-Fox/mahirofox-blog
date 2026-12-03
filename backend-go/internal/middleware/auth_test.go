package middleware

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/lib/pq"

	"mahirofox-blog/backend-go/internal/auth"
	"mahirofox-blog/backend-go/internal/model"
	"mahirofox-blog/backend-go/internal/repository"
)

const (
	testSecret = "middleware-test-secret"
	testIssuer = "admin:test"
)

type stubSessionStore struct {
	repository.Store
	session    *model.AdminSession
	sessionErr error
	user       *model.AdminUser
	userErr    error
}

func (s *stubSessionStore) GetAdminSessionByToken(context.Context, string) (*model.AdminSession, error) {
	return s.session, s.sessionErr
}

func (s *stubSessionStore) GetAdminUserByID(context.Context, string) (*model.AdminUser, error) {
	return s.user, s.userErr
}

type stubRoleStore struct {
	repository.Store
	permissions map[string][]string
	err         error
}

func (s *stubRoleStore) GetRolePermissions(_ context.Context, role string) (*model.RolePermission, error) {
	if s.err != nil {
		return nil, s.err
	}
	perms, ok := s.permissions[role]
	if !ok {
		return nil, errors.New("role not found")
	}
	return &model.RolePermission{Role: role, Permissions: pq.StringArray(perms)}, nil
}

func newTestContext(authorization string) (*gin.Context, *httptest.ResponseRecorder) {
	gin.SetMode(gin.TestMode)
	w := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(w)
	c.Request = httptest.NewRequest(http.MethodGet, "/api/admin/test", nil)
	if authorization != "" {
		c.Request.Header.Set("Authorization", authorization)
	}
	return c, w
}

func signAdminToken(t *testing.T) string {
	t.Helper()
	token, err := auth.SignAdmin(
		[]byte(testSecret), testIssuer, 3600,
		"admin-1", "alice", "/avatar.webp", "super_admin", "sess-1", time.Now(),
	)
	if err != nil {
		t.Fatalf("SignAdmin() error = %v", err)
	}
	return token
}

func TestRequireSession(t *testing.T) {
	token := signAdminToken(t)
	activeSession := &model.AdminSession{
		Token:       token,
		AdminUserID: "admin-1",
		SessionID:   "sess-1",
		ExpiresAt:   time.Now().Add(time.Hour),
	}
	activeUser := &model.AdminUser{ID: "admin-1", Username: "alice", Role: model.AdminRoleSuperAdmin}

	cases := []struct {
		name          string
		authorization string
		session       *model.AdminSession
		sessionErr    error
		user          *model.AdminUser
		userErr       error
		wantStatus    int
	}{
		{
			name:       "missing token",
			wantStatus: http.StatusUnauthorized,
		},
		{
			name:          "invalid token",
			authorization: "Bearer not-a-jwt",
			wantStatus:    http.StatusUnauthorized,
		},
		{
			name:          "session not found",
			authorization: "Bearer " + token,
			sessionErr:    repository.ErrAdminSessionNotFound,
			wantStatus:    http.StatusUnauthorized,
		},
		{
			name:          "session owner mismatch",
			authorization: "Bearer " + token,
			session:       &model.AdminSession{AdminUserID: "admin-2", ExpiresAt: time.Now().Add(time.Hour)},
			wantStatus:    http.StatusUnauthorized,
		},
		{
			name:          "expired session",
			authorization: "Bearer " + token,
			session:       &model.AdminSession{AdminUserID: "admin-1", ExpiresAt: time.Now().Add(-time.Minute)},
			wantStatus:    http.StatusUnauthorized,
		},
		{
			name:          "user deleted",
			authorization: "Bearer " + token,
			session:       activeSession,
			userErr:       repository.ErrAdminUserNotFound,
			wantStatus:    http.StatusUnauthorized,
		},
		{
			name:          "success",
			authorization: "Bearer " + token,
			session:       activeSession,
			user:          activeUser,
			wantStatus:    http.StatusOK,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			store := &stubSessionStore{
				session: tc.session, sessionErr: tc.sessionErr,
				user: tc.user, userErr: tc.userErr,
			}
			c, w := newTestContext(tc.authorization)
			RequireSession(store, testSecret, testIssuer)(c)

			if w.Code != tc.wantStatus {
				t.Fatalf("status = %d, want %d", w.Code, tc.wantStatus)
			}
			if tc.wantStatus == http.StatusOK {
				if got := c.GetString(CtxKeyUserID); got != "admin-1" {
					t.Fatalf("userId = %q, want admin-1", got)
				}
				if got := c.GetString(CtxKeyRole); got != string(model.AdminRoleSuperAdmin) {
					t.Fatalf("role = %q, want super_admin", got)
				}
			}
		})
	}
}

func TestRequirePermission(t *testing.T) {
	store := &stubRoleStore{permissions: map[string][]string{
		"super_admin": {"*"},
		"reader":      {"blog:read"},
	}}

	cases := []struct {
		name       string
		role       string
		hasRole    bool
		perm       string
		store      *stubRoleStore
		wantStatus int
	}{
		{name: "no role in context", hasRole: false, perm: "blog:read", store: store, wantStatus: http.StatusUnauthorized},
		{name: "empty role", role: "", hasRole: true, perm: "blog:read", store: store, wantStatus: http.StatusUnauthorized},
		{name: "store error", role: "reader", hasRole: true, perm: "blog:read", store: &stubRoleStore{err: errors.New("db down")}, wantStatus: http.StatusForbidden},
		{name: "permission missing", role: "reader", hasRole: true, perm: "blog:delete", store: store, wantStatus: http.StatusForbidden},
		{name: "exact permission", role: "reader", hasRole: true, perm: "blog:read", store: store, wantStatus: http.StatusOK},
		{name: "wildcard permission", role: "super_admin", hasRole: true, perm: "anything:any", store: store, wantStatus: http.StatusOK},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			c, w := newTestContext("")
			if tc.hasRole {
				c.Set(CtxKeyRole, tc.role)
			}
			RequirePermission(tc.store, tc.perm)(c)

			if w.Code != tc.wantStatus {
				t.Fatalf("status = %d, want %d", w.Code, tc.wantStatus)
			}
		})
	}
}

func TestRequirePasswordChanged(t *testing.T) {
	cases := []struct {
		name       string
		mustChange bool
		wantStatus int
		wantCode   string
	}{
		{name: "password already changed", mustChange: false, wantStatus: http.StatusOK},
		{name: "initial password pending", mustChange: true, wantStatus: http.StatusForbidden},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			c, w := newTestContext("")
			c.Set(CtxKeyMustChangePwd, tc.mustChange)
			RequirePasswordChanged()(c)
			if w.Code != tc.wantStatus {
				t.Fatalf("status = %d, want %d", w.Code, tc.wantStatus)
			}
		})
	}
}

func TestHasPermission(t *testing.T) {
	store := &stubRoleStore{permissions: map[string][]string{
		"reader": {"blog:read"},
	}}

	c, _ := newTestContext("")
	if HasPermission(c, store, "blog:read") {
		t.Fatal("HasPermission() without role = true, want false")
	}

	c.Set(CtxKeyRole, "reader")
	if !HasPermission(c, store, "blog:read") {
		t.Fatal("HasPermission(blog:read) = false, want true")
	}
	if HasPermission(c, store, "blog:delete") {
		t.Fatal("HasPermission(blog:delete) = true, want false")
	}
}

func TestSupportingHelpers(t *testing.T) {
	t.Run("secretMatches", func(t *testing.T) {
		cases := []struct {
			name     string
			secret   string
			provided string
			want     bool
		}{
			{"empty secret", "", "", false},
			{"length mismatch", "abc", "ab", false},
			{"mismatch", "abc", "abd", false},
			{"match", "abc", "abc", true},
		}
		for _, tc := range cases {
			t.Run(tc.name, func(t *testing.T) {
				if got := secretMatches(tc.secret, tc.provided); got != tc.want {
					t.Fatalf("secretMatches() = %v, want %v", got, tc.want)
				}
			})
		}
	})

	t.Run("hasPermission", func(t *testing.T) {
		cases := []struct {
			name   string
			perms  []string
			target string
			want   bool
		}{
			{"empty", nil, "blog:read", false},
			{"no match", []string{"blog:read"}, "blog:delete", false},
			{"exact", []string{"blog:read", "blog:delete"}, "blog:read", true},
			{"wildcard", []string{"*"}, "blog:read", true},
		}
		for _, tc := range cases {
			t.Run(tc.name, func(t *testing.T) {
				if got := hasPermission(tc.perms, tc.target); got != tc.want {
					t.Fatalf("hasPermission() = %v, want %v", got, tc.want)
				}
			})
		}
	})

	t.Run("extractBearerToken", func(t *testing.T) {
		cases := []struct {
			name string
			auth string
			want string
		}{
			{"empty", "", ""},
			{"not bearer", "Basic abc", ""},
			{"valid", "Bearer token-123", "token-123"},
			{"whitespace trimmed", "Bearer   token-123  ", "token-123"},
		}
		for _, tc := range cases {
			t.Run(tc.name, func(t *testing.T) {
				c, _ := newTestContext(tc.auth)
				if got := extractBearerToken(c); got != tc.want {
					t.Fatalf("extractBearerToken() = %q, want %q", got, tc.want)
				}
			})
		}
	})
}
