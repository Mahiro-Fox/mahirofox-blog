package auth

import (
	"errors"
	"testing"
	"time"
)

const (
	testSecret      = "test-secret"
	testAdminIssuer = "admin:test"
	testUserIssuer  = "user:test"
)

func signTestAdmin(t *testing.T, ttl int, issuer string) string {
	t.Helper()
	token, err := SignAdmin(
		[]byte(testSecret), issuer, ttl,
		"admin-1", "alice", "/avatar.webp", "super_admin", "sess-1", time.Now(),
	)
	if err != nil {
		t.Fatalf("SignAdmin() error = %v", err)
	}
	return token
}

func TestAdminTokenRoundTrip(t *testing.T) {
	token := signTestAdmin(t, 3600, testAdminIssuer)
	claims, err := VerifyAdmin(token, []byte(testSecret), testAdminIssuer)
	if err != nil {
		t.Fatalf("VerifyAdmin() error = %v", err)
	}
	if claims.UserID != "admin-1" || claims.Username != "alice" || claims.Role != "super_admin" {
		t.Fatalf("unexpected claims: %+v", claims)
	}
	if claims.SessionID != "sess-1" {
		t.Fatalf("SessionID = %q, want sess-1", claims.SessionID)
	}
	if claims.ExpiresAtUnix() <= time.Now().Unix() {
		t.Fatalf("ExpiresAtUnix() = %d, want future", claims.ExpiresAtUnix())
	}
}

func TestUserTokenRoundTrip(t *testing.T) {
	token, err := SignUser(
		[]byte(testSecret), testUserIssuer, 3600,
		"account-1", "bob", "bob@example.com", "sess-2", time.Now(),
	)
	if err != nil {
		t.Fatalf("SignUser() error = %v", err)
	}
	claims, err := VerifyUser(token, []byte(testSecret), testUserIssuer)
	if err != nil {
		t.Fatalf("VerifyUser() error = %v", err)
	}
	if claims.AccountID != "account-1" || claims.Email != "bob@example.com" {
		t.Fatalf("unexpected claims: %+v", claims)
	}
}

func TestVerifyRejectsInvalidTokens(t *testing.T) {
	expired := signTestAdmin(t, -60, testAdminIssuer)
	wrongIssuer := signTestAdmin(t, 3600, "admin:other")

	cases := []struct {
		name    string
		token   string
		secret  []byte
		issuer  string
		wantErr error
	}{
		{name: "empty token", token: "", secret: []byte(testSecret), issuer: testAdminIssuer, wantErr: ErrInvalidToken},
		{name: "empty secret", token: signTestAdmin(t, 3600, testAdminIssuer), secret: nil, issuer: testAdminIssuer, wantErr: ErrInvalidToken},
		{name: "wrong secret", token: signTestAdmin(t, 3600, testAdminIssuer), secret: []byte("other-secret"), issuer: testAdminIssuer},
		{name: "wrong issuer", token: wrongIssuer, secret: []byte(testSecret), issuer: testAdminIssuer},
		{name: "expired", token: expired, secret: []byte(testSecret), issuer: testAdminIssuer},
		{name: "garbage", token: "not-a-jwt", secret: []byte(testSecret), issuer: testAdminIssuer},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			_, err := VerifyAdmin(tc.token, tc.secret, tc.issuer)
			assertTokenError(t, err, tc.wantErr)
		})
	}
}

func TestAdminAndUserTokenCannotCrossUse(t *testing.T) {
	adminToken := signTestAdmin(t, 3600, testAdminIssuer)
	userToken, err := SignUser(
		[]byte(testSecret), testUserIssuer, 3600,
		"account-1", "bob", "", "sess-2", time.Now(),
	)
	if err != nil {
		t.Fatalf("SignUser() error = %v", err)
	}

	// admin token 用 user 的 issuer 校验、user token 用 admin 的 issuer 校验都应失败
	if _, err := VerifyUser(adminToken, []byte(testSecret), testUserIssuer); err == nil {
		t.Fatal("VerifyUser(admin token) = nil error, want failure")
	}
	if _, err := VerifyAdmin(userToken, []byte(testSecret), testAdminIssuer); err == nil {
		t.Fatal("VerifyAdmin(user token) = nil error, want failure")
	}
}

func TestSignRejectsEmptySecret(t *testing.T) {
	if _, err := SignAdmin(nil, testAdminIssuer, 60, "id", "u", "", "user", "s", time.Now()); err == nil {
		t.Fatal("SignAdmin(nil secret) = nil error, want failure")
	}
	if _, err := SignUser(nil, testUserIssuer, 60, "id", "u", "", "s", time.Now()); err == nil {
		t.Fatal("SignUser(nil secret) = nil error, want failure")
	}
}

func assertTokenError(t *testing.T, err, wantErr error) {
	t.Helper()
	if wantErr != nil {
		if !errors.Is(err, wantErr) {
			t.Fatalf("error = %v, want %v", err, wantErr)
		}
		return
	}
	if err == nil {
		t.Fatal("error = nil, want failure")
	}
}
