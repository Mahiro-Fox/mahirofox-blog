package service

import (
	"context"
	"errors"
	"testing"

	"golang.org/x/crypto/bcrypt"

	"mahirofox-blog/backend-go/internal/model"
	"mahirofox-blog/backend-go/internal/repository"
)

type adminUserStub struct {
	repository.Store
	byID              map[string]*model.AdminUser
	byName            map[string]*model.AdminUser
	createErr         error
	updateErr         error
	created           *model.AdminUser
	updatedID         string
	patch             *model.AdminUserPatch
	deletedSessions   []string
	deleteSessionErr  error
	sessionDeleteCall int
}

func (s *adminUserStub) GetAdminUserByID(_ context.Context, id string) (*model.AdminUser, error) {
	if u, ok := s.byID[id]; ok {
		return u, nil
	}
	return nil, repository.ErrAdminUserNotFound
}

func (s *adminUserStub) GetAdminUserByUsername(_ context.Context, username string) (*model.AdminUser, error) {
	if u, ok := s.byName[username]; ok {
		return u, nil
	}
	return nil, repository.ErrAdminUserNotFound
}

func (s *adminUserStub) CreateAdminUser(_ context.Context, u *model.AdminUser) error {
	if s.createErr != nil {
		return s.createErr
	}
	s.created = u
	return nil
}

func (s *adminUserStub) UpdateAdminUser(_ context.Context, id string, patch *model.AdminUserPatch) error {
	if s.updateErr != nil {
		return s.updateErr
	}
	s.updatedID = id
	s.patch = patch
	return nil
}

func (s *adminUserStub) DeleteAdminSessionsByAdminUserID(_ context.Context, id string) (int64, error) {
	s.sessionDeleteCall++
	s.deletedSessions = append(s.deletedSessions, id)
	return 1, s.deleteSessionErr
}

func newAdminUserStub() *adminUserStub {
	return &adminUserStub{
		byID:   map[string]*model.AdminUser{},
		byName: map[string]*model.AdminUser{},
	}
}

func TestCreateAdminUser(t *testing.T) {
	cases := []struct {
		name       string
		input      model.AdminUserCreateInput
		seed       *model.AdminUser
		wantErr    error
		wantName   string
		wantCreate bool
	}{
		{
			name:    "empty username",
			input:   model.AdminUserCreateInput{Username: "   ", Password: "secret123", Role: model.AdminRoleUser},
			wantErr: ErrInvalidAccountInput,
		},
		{
			name:    "password too short",
			input:   model.AdminUserCreateInput{Username: "alice", Password: "123", Role: model.AdminRoleUser},
			wantErr: ErrPasswordTooShort,
		},
		{
			name:    "invalid role",
			input:   model.AdminUserCreateInput{Username: "alice", Password: "secret123", Role: "guest"},
			wantErr: ErrAdminRoleInvalid,
		},
		{
			name:    "duplicate after trim",
			input:   model.AdminUserCreateInput{Username: " alice ", Password: "secret123", Role: model.AdminRoleUser},
			seed:    &model.AdminUser{ID: "u-1", Username: "alice"},
			wantErr: ErrAdminUsernameTaken,
		},
		{
			name:       "success trims username and hashes password",
			input:      model.AdminUserCreateInput{Username: " bob ", Password: "secret123", Role: model.AdminRoleUser},
			wantName:   "bob",
			wantCreate: true,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			stub := newAdminUserStub()
			if tc.seed != nil {
				stub.byName[tc.seed.Username] = tc.seed
			}

			user, err := CreateAdminUser(context.Background(), stub, tc.input)
			if tc.wantErr != nil {
				if !errors.Is(err, tc.wantErr) {
					t.Fatalf("error = %v, want %v", err, tc.wantErr)
				}
				if stub.created != nil {
					t.Fatal("CreateAdminUser persisted a user on validation failure")
				}
				return
			}
			if err != nil {
				t.Fatalf("CreateAdminUser() error = %v", err)
			}
			if user.Username != tc.wantName {
				t.Fatalf("Username = %q, want %q", user.Username, tc.wantName)
			}
			if !tc.wantCreate || stub.created == nil {
				t.Fatal("CreateAdminUser did not persist user")
			}
			if err := bcrypt.CompareHashAndPassword([]byte(user.PasswordHash), []byte(tc.input.Password)); err != nil {
				t.Fatalf("stored password hash does not match: %v", err)
			}
		})
	}
}

func TestVerifyAdminUser(t *testing.T) {
	okHash, err := bcrypt.GenerateFromPassword([]byte("secret123"), bcrypt.MinCost)
	if err != nil {
		t.Fatalf("GenerateFromPassword() error = %v", err)
	}

	cases := []struct {
		name     string
		seed     *model.AdminUser
		password string
		wantErr  error
	}{
		{name: "user not found", password: "secret123", wantErr: ErrInvalidCredentials},
		{
			name:     "wrong password",
			seed:     &model.AdminUser{ID: "u-1", Username: "alice", PasswordHash: string(okHash)},
			password: "wrong",
			wantErr:  ErrInvalidCredentials,
		},
		{
			name:     "success",
			seed:     &model.AdminUser{ID: "u-1", Username: "alice", PasswordHash: string(okHash)},
			password: "secret123",
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			stub := newAdminUserStub()
			if tc.seed != nil {
				stub.byName[tc.seed.Username] = tc.seed
			}
			user, err := VerifyAdminUser(context.Background(), stub, "alice", tc.password)
			if tc.wantErr != nil {
				if !errors.Is(err, tc.wantErr) {
					t.Fatalf("error = %v, want %v", err, tc.wantErr)
				}
				return
			}
			if err != nil {
				t.Fatalf("VerifyAdminUser() error = %v", err)
			}
			if user.ID != "u-1" {
				t.Fatalf("user.ID = %q, want u-1", user.ID)
			}
		})
	}
}

func TestUpdateAdminUser(t *testing.T) {
	self := &model.AdminUser{ID: "u-1", Username: "alice", Role: model.AdminRoleUser}
	other := &model.AdminUser{ID: "u-2", Username: "bob", Role: model.AdminRoleUser}
	empty := ""
	blank := "   "
	alice := "alice"
	bob := "bob"
	invalidRole := model.AdminUserRole("guest")
	validRole := model.AdminRoleSuperAdmin

	cases := []struct {
		name       string
		id         string
		input      model.AdminUserUpdateInput
		wantErr    error
		wantName   *string
		wantRole   *model.AdminUserRole
		wantUpdate bool
	}{
		{name: "user not found", id: "missing", input: model.AdminUserUpdateInput{}, wantErr: repository.ErrAdminUserNotFound},
		{name: "empty username", id: "u-1", input: model.AdminUserUpdateInput{Username: &blank}, wantErr: ErrInvalidAccountInput},
		{
			name:    "duplicate username",
			id:      "u-1",
			input:   model.AdminUserUpdateInput{Username: &bob},
			wantErr: ErrAdminUsernameTaken,
		},
		{
			name:       "same username allowed",
			id:         "u-1",
			input:      model.AdminUserUpdateInput{Username: &alice},
			wantName:   &alice,
			wantUpdate: true,
		},
		{
			name:    "invalid role",
			id:      "u-1",
			input:   model.AdminUserUpdateInput{Role: &invalidRole},
			wantErr: ErrAdminRoleInvalid,
		},
		{
			name:       "role update",
			id:         "u-1",
			input:      model.AdminUserUpdateInput{Role: &validRole},
			wantRole:   &validRole,
			wantUpdate: true,
		},
		{
			name:    "empty string username",
			id:      "u-1",
			input:   model.AdminUserUpdateInput{Username: &empty},
			wantErr: ErrInvalidAccountInput,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			stub := newAdminUserStub()
			stub.byID[self.ID] = self
			stub.byID[other.ID] = other
			stub.byName[self.Username] = self
			stub.byName[other.Username] = other

			_, err := UpdateAdminUser(context.Background(), stub, tc.id, tc.input)
			if tc.wantErr != nil {
				if !errors.Is(err, tc.wantErr) {
					t.Fatalf("error = %v, want %v", err, tc.wantErr)
				}
				return
			}
			if err != nil {
				t.Fatalf("UpdateAdminUser() error = %v", err)
			}
			if !tc.wantUpdate || stub.patch == nil {
				t.Fatal("UpdateAdminUser did not persist patch")
			}
			if tc.wantName != nil && (stub.patch.Username == nil || *stub.patch.Username != *tc.wantName) {
				t.Fatalf("patch.Username = %v, want %q", stub.patch.Username, *tc.wantName)
			}
			if tc.wantRole != nil && (stub.patch.Role == nil || *stub.patch.Role != *tc.wantRole) {
				t.Fatalf("patch.Role = %v, want %q", stub.patch.Role, *tc.wantRole)
			}
		})
	}
}

func TestChangeOwnAdminPassword(t *testing.T) {
	t.Run("password too short", func(t *testing.T) {
		stub := newAdminUserStub()
		if err := ChangeOwnAdminPassword(context.Background(), stub, "u-1", "short"); !errors.Is(err, ErrPasswordTooShort) {
			t.Fatalf("error = %v, want %v", err, ErrPasswordTooShort)
		}
		if stub.patch != nil {
			t.Fatal("invalid password should not be persisted")
		}
	})

	t.Run("success clears must change flag", func(t *testing.T) {
		stub := newAdminUserStub()
		if err := ChangeOwnAdminPassword(context.Background(), stub, "u-1", "secret123"); err != nil {
			t.Fatalf("ChangeOwnAdminPassword() error = %v", err)
		}
		if stub.patch == nil || stub.patch.PasswordHash == nil {
			t.Fatal("password hash not persisted")
		}
		if stub.patch.MustChangePassword == nil || *stub.patch.MustChangePassword {
			t.Fatal("MustChangePassword should be false")
		}
		if stub.sessionDeleteCall != 0 {
			t.Fatal("self password change should keep current session")
		}
	})
}

func TestUpdateAdminUserPassword(t *testing.T) {
	t.Run("password too short", func(t *testing.T) {
		stub := newAdminUserStub()
		err := UpdateAdminUserPassword(context.Background(), stub, "u-1", "123")
		if !errors.Is(err, ErrPasswordTooShort) {
			t.Fatalf("error = %v, want %v", err, ErrPasswordTooShort)
		}
		if stub.sessionDeleteCall != 0 {
			t.Fatal("short password should not touch sessions")
		}
	})

	t.Run("update failure does not clear sessions", func(t *testing.T) {
		stub := newAdminUserStub()
		stub.updateErr = errors.New("db down")
		err := UpdateAdminUserPassword(context.Background(), stub, "u-1", "secret123")
		if err == nil {
			t.Fatal("UpdateAdminUserPassword() error = nil, want failure")
		}
		if stub.sessionDeleteCall != 0 {
			t.Fatal("sessions should not be cleared when update fails")
		}
	})

	t.Run("success clears sessions", func(t *testing.T) {
		stub := newAdminUserStub()
		if err := UpdateAdminUserPassword(context.Background(), stub, "u-1", "secret123"); err != nil {
			t.Fatalf("UpdateAdminUserPassword() error = %v", err)
		}
		if stub.patch == nil || stub.patch.PasswordHash == nil {
			t.Fatal("password hash not persisted")
		}
		if stub.patch.MustChangePassword == nil || *stub.patch.MustChangePassword {
			t.Fatal("MustChangePassword should be false after reset")
		}
		if err := bcrypt.CompareHashAndPassword([]byte(*stub.patch.PasswordHash), []byte("secret123")); err != nil {
			t.Fatalf("stored hash does not match: %v", err)
		}
		if stub.sessionDeleteCall != 1 || stub.deletedSessions[0] != "u-1" {
			t.Fatalf("sessions cleared = %v, want [u-1]", stub.deletedSessions)
		}
	})

	t.Run("session cleanup failure is surfaced", func(t *testing.T) {
		stub := newAdminUserStub()
		stub.deleteSessionErr = errors.New("db down")
		err := UpdateAdminUserPassword(context.Background(), stub, "u-1", "secret123")
		if err == nil {
			t.Fatal("UpdateAdminUserPassword() error = nil, want cleanup failure")
		}
	})
}
