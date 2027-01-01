package auth

import (
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"fmt"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/golang-jwt/jwt/v5"
	"github.com/openpost/backend/internal/secondfactor"
	"golang.org/x/crypto/bcrypt"
)

const TokenTTL = 7 * 24 * time.Hour

const passwordHashPrefix = "$openpost$bcrypt-sha256$"

// ErrMissingSigningSecret is returned when the service has no JWT secret. An
// empty HMAC key would let anyone sign a valid session token.
var ErrMissingSigningSecret = errors.New("the JWT signing secret is empty")

type Service struct {
	jwtSecret []byte
}

func NewService(jwtSecret string) *Service {
	return &Service{
		jwtSecret: []byte(jwtSecret),
	}
}

func (s *Service) HashPassword(password string) (string, error) {
	bytes, err := bcrypt.GenerateFromPassword(prehashPassword(password), bcrypt.DefaultCost)
	if err != nil {
		return "", err
	}
	return passwordHashPrefix + string(bytes), nil
}

func (s *Service) CheckPassword(password, hash string) bool {
	if hash == "" {
		// Use the same KDF cost when the account does not exist. The fixed hash
		// is never a credential and cannot make this branch authenticate.
		_ = bcrypt.CompareHashAndPassword([]byte("$2a$10$7EqJtq98hPqEX7fNZaFWoO5EFnENhRcwkpvaUnZeRsAG57IB6du9e"), prehashPassword(password))
		return false
	}
	candidate := []byte(password)
	if strings.HasPrefix(hash, passwordHashPrefix) {
		hash = strings.TrimPrefix(hash, passwordHashPrefix)
		candidate = prehashPassword(password)
	}
	err := bcrypt.CompareHashAndPassword([]byte(hash), candidate)
	return err == nil
}

// prehashPassword lets the documented Unicode password policy exceed
// bcrypt's 72-byte input limit. The versioned database prefix above keeps
// existing raw-bcrypt hashes readable until the user next changes a password.
func prehashPassword(password string) []byte {
	digest := sha256.Sum256([]byte(password))
	encoded := make([]byte, base64.RawStdEncoding.EncodedLen(len(digest)))
	base64.RawStdEncoding.Encode(encoded, digest[:])
	return encoded
}

type Claims struct {
	UserID    string `json:"user_id"`
	Email     string `json:"email"`
	SessionID string `json:"session_id,omitempty"`
	jwt.RegisteredClaims
}

func (s *Service) GenerateToken(answer secondfactor.Answer, email string) (string, error) {
	return s.GenerateTokenWithSession(answer, email, "", time.Now().UTC().Add(TokenTTL))
}

func (s *Service) GenerateTokenWithSession(answer secondfactor.Answer, email, sessionID string, expiresAt time.Time) (string, error) {
	userID, err := answer.UserID()
	if err != nil {
		return "", err
	}
	claims := &Claims{
		UserID:    userID,
		Email:     email,
		SessionID: sessionID,
		RegisteredClaims: jwt.RegisteredClaims{
			ExpiresAt: jwt.NewNumericDate(expiresAt.UTC()),
			IssuedAt:  jwt.NewNumericDate(time.Now()),
			Issuer:    "openpost",
		},
	}
	if sessionID != "" {
		claims.ID = sessionID
	}

	if len(s.jwtSecret) == 0 {
		return "", ErrMissingSigningSecret
	}
	token := jwt.NewWithClaims(jwt.SigningMethodHS256, claims)
	return token.SignedString(s.jwtSecret)
}

func (s *Service) ValidateToken(tokenString string) (*Claims, error) {
	if len(s.jwtSecret) == 0 {
		return nil, ErrMissingSigningSecret
	}
	token, err := jwt.ParseWithClaims(tokenString, &Claims{}, func(_ *jwt.Token) (interface{}, error) {
		return s.jwtSecret, nil
	}, jwt.WithValidMethods([]string{jwt.SigningMethodHS256.Alg()}), jwt.WithIssuer("openpost"))

	if err != nil {
		return nil, err
	}

	if claims, ok := token.Claims.(*Claims); ok && token.Valid {
		return claims, nil
	}

	return nil, jwt.ErrSignatureInvalid
}

// ValidateNewPassword enforces the password rules shared by registration,
// password changes, resets, and operator account provisioning.
func ValidateNewPassword(password string) error {
	characters := utf8.RuneCountInString(password)
	if characters < 12 {
		return fmt.Errorf("password must be at least 12 characters")
	}
	if characters > 1024 {
		return fmt.Errorf("password is too long")
	}
	return nil
}
