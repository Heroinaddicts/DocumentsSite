package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"reflect"
	"strings"
)

// Each signature owns its parameter order, results and build condition.
// Pointers represent an explicit JSON null. Empty lists are written as [].
type Version struct {
	Kind       string      `json:"kind"`
	Symbol     string      `json:"symbol"`
	Header     string      `json:"header"`
	Source     string      `json:"source"`
	Signatures []Signature `json:"signatures"`
	Members    []Member    `json:"members"`
	Errors     []ErrorCase `json:"errors"`
	Threading  string      `json:"threading"`
	Lifetime   string      `json:"lifetime"`
	Usage      string      `json:"usage"`
	Example    string      `json:"example"`
	RPC        *RPCVersion `json:"-"`
}

// RPC is a separate wire format selected by the language key. Do not let
// ordinary signature fields leak into it or silently discard them on save.
func (v Version) rpcOnly() bool {
	return v.RPC != nil && reflect.DeepEqual(v, Version{RPC: v.RPC})
}

func (v Version) MarshalJSON() ([]byte, error) {
	type ordinary Version
	var value any = ordinary(v)
	if v.RPC != nil {
		if !v.rpcOnly() {
			return nil, errors.New("RPC 不能包含普通语言版本字段")
		}
		value = v.RPC
	}
	// Leave HTML escaping to the outer encoder. On disk, C++ types and
	// examples must retain literal angle brackets and ampersands.
	var out bytes.Buffer
	enc := json.NewEncoder(&out)
	enc.SetEscapeHTML(false)
	if err := enc.Encode(value); err != nil {
		return nil, err
	}
	return bytes.TrimSuffix(out.Bytes(), []byte("\n")), nil
}

type Signature struct {
	Line        *int          `json:"line"`
	Condition   string        `json:"condition"`
	Declaration string        `json:"declaration"`
	Parameters  []Parameter   `json:"parameters"`
	Returns     []ReturnValue `json:"returns"`
}

type Parameter struct {
	Name         string       `json:"name"`
	Type         string       `json:"type"`
	Direction    string       `json:"direction"`
	Required     bool         `json:"required"`
	DefaultValue *string      `json:"defaultValue"`
	Nullable     *bool        `json:"nullable"`
	Unit         string       `json:"unit"`
	Description  string       `json:"description"`
	Constraints  []Constraint `json:"constraints"`
}

type Constraint struct {
	Operator    string `json:"operator"`
	Value       string `json:"value"`
	Description string `json:"description"`
}

type ReturnValue struct {
	Name        string `json:"name"`
	Type        string `json:"type"`
	Description string `json:"description"`
}

type Member struct {
	Name        string `json:"name"`
	Type        string `json:"type"`
	Value       string `json:"value"`
	Description string `json:"description"`
}

type ErrorCase struct {
	When   string `json:"when"`
	Effect string `json:"effect"`
}

// encoding/json alone accepts missing fields, case variants and null for
// non-pointer scalars. The version structs use exact, mandatory JSON keys.
func readVersionObject(data []byte, dest any) error {
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(data, &fields); err != nil {
		return err
	}
	obj := reflect.ValueOf(dest).Elem()
	for i := 0; i < obj.NumField(); i++ {
		name := obj.Type().Field(i).Tag.Get("json")
		if name == "-" {
			continue
		}
		raw, ok := fields[name]
		if !ok {
			return fmt.Errorf("缺少字段 %s", name)
		}
		field := obj.Field(i)
		if field.Kind() != reflect.Pointer && string(raw) == "null" {
			return fmt.Errorf("%s 不能为 null", name)
		}
		if err := json.Unmarshal(raw, field.Addr().Interface()); err != nil {
			return fmt.Errorf("%s: %w", name, err)
		}
		delete(fields, name)
	}
	for name := range fields {
		return fmt.Errorf("未知字段 %q", name)
	}
	return nil
}

func (s *Signature) UnmarshalJSON(data []byte) error   { return readVersionObject(data, s) }
func (p *Parameter) UnmarshalJSON(data []byte) error   { return readVersionObject(data, p) }
func (c *Constraint) UnmarshalJSON(data []byte) error  { return readVersionObject(data, c) }
func (r *ReturnValue) UnmarshalJSON(data []byte) error { return readVersionObject(data, r) }
func (m *Member) UnmarshalJSON(data []byte) error      { return readVersionObject(data, m) }
func (e *ErrorCase) UnmarshalJSON(data []byte) error   { return readVersionObject(data, e) }

func (v *Version) UnmarshalJSON(data []byte) error {
	var version Version
	if err := readVersionObject(data, &version); err != nil {
		return err
	}
	if err := version.validate(); err != nil {
		return err
	}
	*v = version
	return nil
}

func (v Version) validate() error {
	switch v.Kind {
	case "method", "function", "callback", "macro", "type", "enum", "constant", "alias", "procedure", "query":
	default:
		return fmt.Errorf("无效的 kind %q", v.Kind)
	}
	if len(v.Signatures) == 0 {
		return errors.New("signatures 至少需要一个签名")
	}
	if v.Members == nil || v.Errors == nil {
		return errors.New("members 和 errors 必须是数组")
	}
	for i, sig := range v.Signatures {
		if sig.Line != nil && (*sig.Line < 1 || int64(*sig.Line) > 1<<53-1) {
			return fmt.Errorf("signatures[%d].line 必须为有效的正整数或 null", i)
		}
		if sig.Parameters == nil || sig.Returns == nil {
			return fmt.Errorf("signatures[%d] 的 parameters 和 returns 必须是数组", i)
		}
		for j, p := range sig.Parameters {
			if err := p.validate(); err != nil {
				return fmt.Errorf("signatures[%d].parameters[%d]: %w", i, j, err)
			}
		}
		for j, r := range sig.Returns {
			if strings.TrimSpace(r.Type) == "" {
				return fmt.Errorf("signatures[%d].returns[%d].type 不能为空", i, j)
			}
		}
	}
	return nil
}

func (p Parameter) validate() error {
	if strings.TrimSpace(p.Type) == "" {
		return errors.New("type 不能为空")
	}
	switch p.Direction {
	case "in", "out", "inout", "unknown":
	default:
		return fmt.Errorf("无效的 direction %q", p.Direction)
	}
	if p.Constraints == nil {
		return errors.New("constraints 必须是数组")
	}
	for i, c := range p.Constraints {
		switch c.Operator {
		case "eq", "ne", "gt", "gte", "lt", "lte", "special", "lengthFrom", "note":
		default:
			return fmt.Errorf("constraints[%d].operator 无效 %q", i, c.Operator)
		}
	}
	return nil
}
