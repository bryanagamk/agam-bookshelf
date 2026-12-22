package pdfmeta

import (
	"bytes"
	"encoding/hex"
	"strconv"
)

// object is what lexObject finds out about an object. Positions are relative
// to the start of its body.
type object struct {
	ok  bool  // the syntax is clear
	end int64 // after "endobj" or "stream"; if !ok, after what was examined
	// resume is where to go on if !ok: after the last complete value, or 0.
	resume int64

	stream       bool
	typ, subtype string // entries of the outermost dictionary
	length       int64  // direct /Length, or -1
	typeKnown    bool   // /Type is absent or a single name
	keys         keySet
}

// keySet has the keys of the outermost dictionary that tell structure elements
// and number trees, which need no /Type, from the objects that are wanted, and
// streams with a damaged /Type.
type keySet uint8

const (
	keyS keySet = 1 << iota
	keyP
	keyK    // or /Pg
	keyNums // number trees, such as the one from content to structure elements
	keyNeeded
	keyStructure // of streams with objects or cross-references
)

var knownKeys = map[string]keySet{
	"S": keyS, "P": keyP, "K": keyK, "Pg": keyK, "Nums": keyNums,
	"First": keyStructure, "Root": keyStructure, "W": keyStructure,
	"Kids": keyNeeded, "Pages": keyNeeded, "Contents": keyNeeded, "MediaBox": keyNeeded, "Filter": keyNeeded,
	"Title": keyNeeded, "Author": keyNeeded, "Subject": keyNeeded, "Keywords": keyNeeded, "Producer": keyNeeded, "Creator": keyNeeded,
}

// irrelevant reports whether o, which is not a stream, is certainly not needed.
func (o *object) irrelevant() bool {
	if !o.typeKnown {
		return false
	}
	return irrelevantTypes[o.typ] || o.typ == "" && (o.keys == keyS|keyP|keyK || o.keys == keyNums)
}

const maxNesting = 500

// lexObject reads tokens of b, which starts after "N G obj", up to "endobj" or
// "stream". Unlike a search for these words it does not find them in strings
// and comments. If more is set, b was too short, and the rest is as if the file
// ended there.
func lexObject(b []byte) (o object, more bool) {
	o = object{length: -1, typeKnown: true}
	var open []byte    // '<' or '[' for each unclosed container
	var key string     // in the outermost dictionary, until its value starts
	var lastKey string // the same, until the next key
	isDict := false    // the last value at the top was a dictionary
	i := 0
	stop := func(needMore bool) (object, bool) {
		o.ok, o.end = false, int64(i)
		if needMore {
			o.end = int64(len(b))
		}
		return o, needMore
	}
	// startValue notes a value that is not a name.
	startValue := func() {
		if len(open) == 1 {
			if key == "Type" {
				o.typeKnown = false
			}
			key = ""
		}
	}
	endValue := func(dict bool) {
		if len(open) == 0 {
			o.resume, isDict = int64(i), dict
		}
	}
	for {
		for i < len(b) && isSpace(b[i]) {
			i++
		}
		if i+1 >= len(b) {
			return stop(true)
		}
		switch c := b[i]; c {
		case '%':
			n := bytes.IndexAny(b[i:], "\r\n")
			if n < 0 {
				return stop(true)
			}
			i += n
		case '(':
			n := stringLen(b[i:])
			if n < 0 {
				return stop(true)
			}
			startValue()
			i += n
			endValue(false)
		case '<':
			startValue()
			if b[i+1] == '<' {
				if len(open) == maxNesting {
					return stop(false)
				}
				open = append(open, c)
				i += 2
				continue
			}
			n := bytes.IndexByte(b[i:], '>')
			if n < 0 {
				return stop(true)
			}
			i += n + 1
			endValue(false)
		case '[':
			startValue()
			if len(open) == maxNesting {
				return stop(false)
			}
			open = append(open, c)
			i++
		case '>', ']':
			n, opening := 1, byte('[')
			if c == '>' {
				n, opening = 2, '<'
			}
			if len(open) == 0 || open[len(open)-1] != opening || c == '>' && b[i+1] != '>' {
				return stop(false)
			}
			open = open[:len(open)-1]
			i += n
			endValue(c == '>')
		case ')', '{', '}':
			return stop(false)
		default: // a name, number or keyword
			n := 1
			for i+n < len(b) && isRegular(b[i+n]) {
				n++
			}
			if i+n == len(b) && n < 128 && !bytes.HasPrefix(b[i:], []byte("endobj")) {
				return stop(true)
			}
			word := b[i : i+n]
			top := len(open) == 0
			switch {
			case bytes.HasPrefix(word, []byte("endobj")): // "endobj5 0 obj" exists
				if !top {
					return stop(false)
				}
				i += len("endobj")
				o.ok, o.end = true, int64(i)
				return o, false
			case string(word) == "stream":
				if !top || !isDict {
					return stop(false)
				}
				if len(b)-i-n < 2 {
					return stop(true) // the line break must be visible
				}
				o.ok, o.stream, o.end = true, true, int64(i+n)
				return o, false
			case string(word) == "obj", string(word) == "endstream":
				return stop(false)
			}
			i += n
			if len(open) == 1 && open[0] == '<' {
				switch {
				case c == '/' && key == "":
					key = decodeName(word[1:])
					lastKey = key
					o.keys |= knownKeys[key]
				case c == '/':
					o.setName(key, decodeName(word[1:]))
					key = ""
				default:
					if key == "Length" {
						o.setLength(word)
					} else if string(word) == "R" && lastKey == "Length" {
						o.length = -1
					}
					startValue()
				}
			}
			endValue(false)
		}
	}
}

func (o *object) setName(key, name string) {
	switch key {
	case "Type":
		if o.typ != "" {
			o.typeKnown = false
		}
		o.typ = name
	case "Subtype":
		o.subtype = name
	}
}

func (o *object) setLength(word []byte) {
	if n, err := strconv.ParseInt(string(word), 10, 64); err == nil && n >= 0 {
		o.length = n
	}
}

// stringLen returns the length of the literal string at the start of b, or -1
// if it does not end.
func stringLen(b []byte) int {
	depth := 0
	for i := 0; ; i++ {
		n := bytes.IndexAny(b[min(i, len(b)):], `\()`)
		if n < 0 {
			return -1
		}
		i += n
		switch b[i] {
		case '\\':
			i++
		case '(':
			depth++
		case ')':
			if depth--; depth == 0 {
				return i + 1
			}
		}
	}
}

func decodeName(b []byte) string {
	if bytes.IndexByte(b, '#') < 0 {
		return string(b)
	}
	var name []byte
	for i := 0; i < len(b); i++ {
		if b[i] == '#' && i+2 < len(b) {
			if c, err := hex.DecodeString(string(b[i+1 : i+3])); err == nil {
				name = append(name, c[0])
				i += 2
				continue
			}
		}
		name = append(name, b[i])
	}
	return string(name)
}

func isSpace(c byte) bool { return bytes.IndexByte([]byte(pdfSpace), c) >= 0 }

func isRegular(c byte) bool { return !isSpace(c) && bytes.IndexByte([]byte("()<>[]{}/%"), c) < 0 }
