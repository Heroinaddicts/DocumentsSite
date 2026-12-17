package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"unicode"
)

// RPCVersion describes one remote method. Its messages and examples are data,
// independent of any client language or implementation signature.
type RPCVersion struct {
	Kind            string      `json:"kind"`
	Service         string      `json:"service"`
	Method          string      `json:"method"`
	Source          string      `json:"source"`
	Access          []RPCAccess `json:"access"`
	TimeoutMs       *int        `json:"timeoutMs"`
	Request         []RPCField  `json:"request"`
	Response        []RPCField  `json:"response"`
	Event           []RPCField  `json:"event"`
	Errors          []RPCError  `json:"errors"`
	Idempotency     string      `json:"idempotency"`
	Retry           string      `json:"retry"`
	Cancel          string      `json:"cancel"`
	Usage           string      `json:"usage"`
	ExampleRequest  string      `json:"exampleRequest"`
	ExampleResponse string      `json:"exampleResponse"`
	ExampleEvent    string      `json:"exampleEvent"`
}

type RPCAccess struct {
	Audience   string `json:"audience"`
	Routing    string `json:"routing"`
	Permission string `json:"permission"`
	Example    string `json:"example"`
}

type RPCField struct {
	Name         string   `json:"name"`
	Type         string   `json:"type"`
	Required     bool     `json:"required"`
	DefaultValue *string  `json:"defaultValue"`
	Unit         string   `json:"unit"`
	Min          string   `json:"min"`
	Max          string   `json:"max"`
	Enum         []string `json:"enum"`
	Description  string   `json:"description"`
}

type RPCError struct {
	Code        string `json:"code"`
	Description string `json:"description"`
}

func (a *RPCAccess) UnmarshalJSON(data []byte) error { return readVersionObject(data, a) }
func (f *RPCField) UnmarshalJSON(data []byte) error  { return readVersionObject(data, f) }
func (e *RPCError) UnmarshalJSON(data []byte) error  { return readVersionObject(data, e) }

func (r *RPCVersion) UnmarshalJSON(data []byte) error {
	var rpc RPCVersion
	if err := readVersionObject(data, &rpc); err != nil {
		return err
	}
	if err := rpc.validate(); err != nil {
		return err
	}
	*r = rpc
	return nil
}

func validRPCName(s string) bool {
	// Match the browser's String.trim() so a published document can also be opened for editing.
	return s != "" && strings.TrimFunc(s, func(r rune) bool {
		return r == '\uFEFF' || (r != '\u0085' && unicode.IsSpace(r))
	}) == s
}

func validateRPCAccess(access []RPCAccess) error {
	if len(access) == 0 {
		return errors.New("access 至少需要一个调用方")
	}
	seen := map[string]bool{}
	for i, a := range access {
		if seen[a.Audience] {
			return fmt.Errorf("access[%d].audience 重复 %q", i, a.Audience)
		}
		seen[a.Audience] = true
		switch a.Audience {
		case "SDK":
			if a.Routing != "gateway" {
				return fmt.Errorf("access[%d].routing 对 SDK 只能为 gateway", i)
			}
		case "Internal":
			if a.Routing != "service" && a.Routing != "instance" && a.Routing != "both" {
				return fmt.Errorf("access[%d].routing 对 Internal 只能为 service、instance 或 both", i)
			}
		default:
			return fmt.Errorf("access[%d].audience 必须为 SDK 或 Internal", i)
		}
	}
	return nil
}

func validateRPCFields(fields []RPCField) error {
	if fields == nil {
		return errors.New("必须是数组")
	}
	seen := map[string]bool{}
	for i, f := range fields {
		if !validRPCName(f.Name) || !validRPCName(f.Type) {
			return fmt.Errorf("[%d] 的 name 和 type 不能为空或带有首尾空白", i)
		}
		if seen[f.Name] {
			return fmt.Errorf("[%d].name 重复 %q", i, f.Name)
		}
		seen[f.Name] = true
		if f.Enum == nil {
			return fmt.Errorf("[%d].enum 必须是数组", i)
		}
		values := map[string]bool{}
		for j, value := range f.Enum {
			if !validRPCName(value) || values[value] {
				return fmt.Errorf("[%d].enum[%d] 不能为空、重复或带有首尾空白", i, j)
			}
			values[value] = true
		}
	}
	return nil
}

func (r *RPCVersion) validate() error {
	if r.Kind != "request" && r.Kind != "subscribe" {
		return errors.New("kind 必须为 request 或 subscribe")
	}
	if !validRPCName(r.Service) || !validRPCName(r.Method) {
		return errors.New("service 和 method 不能为空或带有首尾空白")
	}
	if err := validateRPCAccess(r.Access); err != nil {
		return err
	}
	if r.TimeoutMs != nil && (*r.TimeoutMs < 1 || *r.TimeoutMs > 60000) {
		return errors.New("timeoutMs 必须为 1 至 60000 的整数或 null")
	}
	if r.Kind == "request" && (len(r.Event) != 0 || r.ExampleEvent != "") {
		return errors.New("request 的 event 必须为空数组，exampleEvent 必须为空字符串")
	}
	for _, table := range []struct {
		name   string
		fields []RPCField
	}{{"request", r.Request}, {"response", r.Response}, {"event", r.Event}} {
		if err := validateRPCFields(table.fields); err != nil {
			return fmt.Errorf("%s: %w", table.name, err)
		}
	}
	if r.Errors == nil {
		return errors.New("errors 必须是数组")
	}
	codes := map[string]bool{}
	for i, e := range r.Errors {
		if !validRPCName(e.Code) || e.Code == "OK" || codes[e.Code] {
			return fmt.Errorf("errors[%d].code 不能为 OK、空值、重复值或带有首尾空白", i)
		}
		codes[e.Code] = true
	}
	// Validate syntax without decoding the examples into float64 values.
	if s := r.ExampleRequest; s != "" && (!json.Valid([]byte(s)) || !strings.HasPrefix(strings.TrimSpace(s), "{")) {
		return errors.New("exampleRequest 必须是 JSON 对象或空字符串")
	}
	if s := r.ExampleResponse; s != "" && !json.Valid([]byte(s)) {
		return errors.New("exampleResponse 必须是合法 JSON 或空字符串")
	}
	if s := r.ExampleEvent; s != "" && !json.Valid([]byte(s)) {
		return errors.New("exampleEvent 必须是合法 JSON 或空字符串")
	}
	return nil
}
