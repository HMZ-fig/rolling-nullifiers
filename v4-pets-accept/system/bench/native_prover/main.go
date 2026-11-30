// A batch prover adapter for the archived uncompressed snarkjs BN254 zkeys.
// Computes the same Groth16 MSMs and odd-domain QAP as the snarkjs pipeline.
package main

import (
	"bufio"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math/big"
	"os"

	"github.com/consensys/gnark-crypto/ecc"
	"github.com/consensys/gnark-crypto/ecc/bn254"
	"github.com/consensys/gnark-crypto/ecc/bn254/fp"
	"github.com/consensys/gnark-crypto/ecc/bn254/fr"
	"github.com/consensys/gnark-crypto/ecc/bn254/fr/fft"
)

type coefficient struct {
	matrix, constraint, wire int
	value                    fr.Element
}

type key struct {
	n, public            int
	domain               *fft.Domain
	shift                []fr.Element
	coef                 []coefficient
	alpha, beta1, delta1 bn254.G1Affine
	beta2, delta2        bn254.G2Affine
	a, b1, c, h          []bn254.G1Affine
	b2                   []bn254.G2Affine
}

func require(ok bool, message string) {
	if !ok {
		panic(message)
	}
}

func u32(data []byte) int { return int(binary.LittleEndian.Uint32(data)) }

func sections(data []byte, magic string, version int) map[int][]byte {
	require(len(data) >= 12 && string(data[:4]) == magic && u32(data[4:]) == version, "bad archive header")
	count := u32(data[8:])
	data = data[12:]
	result := make(map[int][]byte)
	for i := 0; i < count; i++ {
		require(len(data) >= 12, "short section header")
		typ := u32(data)
		size := binary.LittleEndian.Uint64(data[4:])
		data = data[12:]
		require(size <= uint64(len(data)) && result[typ] == nil, "invalid section")
		result[typ] = data[:int(size)]
		data = data[int(size):]
	}
	require(len(data) == 0, "extra archive bytes")
	return result
}

func limbs(b []byte) [4]uint64 {
	return [4]uint64{binary.LittleEndian.Uint64(b), binary.LittleEndian.Uint64(b[8:]),
		binary.LittleEndian.Uint64(b[16:]), binary.LittleEndian.Uint64(b[24:])}
}

func g1(b []byte) bn254.G1Affine {
	return bn254.G1Affine{X: fp.Element(limbs(b)), Y: fp.Element(limbs(b[32:]))}
}

func g2(b []byte) bn254.G2Affine {
	var point bn254.G2Affine
	point.X.A0 = fp.Element(limbs(b))
	point.X.A1 = fp.Element(limbs(b[32:]))
	point.Y.A0 = fp.Element(limbs(b[64:]))
	point.Y.A1 = fp.Element(limbs(b[96:]))
	return point
}

func points[G any](b []byte, count, size int, decode func([]byte) G) []G {
	require(len(b) == count*size, "wrong point count")
	dest := make([]G, count)
	for i := range dest {
		dest[i] = decode(b[i*size:])
	}
	return dest
}

func littleInteger(b []byte) *big.Int {
	var reverse [32]byte
	require(len(b) == len(reverse), "wrong field width")
	for i, v := range b {
		reverse[31-i] = v
	}
	return new(big.Int).SetBytes(reverse[:])
}

func readKey(path string) *key {
	bytes, err := os.ReadFile(path)
	if err != nil {
		panic(err)
	}
	sec := sections(bytes, "zkey", 1)
	require(u32(sec[1]) == 1, "wrong proving scheme")
	head := sec[2]
	require(len(head) == 660 && u32(head) == 32 && u32(head[36:]) == 32, "wrong zkey layout")
	require(littleInteger(head[4:36]).Cmp(fp.Modulus()) == 0 &&
		littleInteger(head[40:72]).Cmp(fr.Modulus()) == 0, "wrong zkey curve")
	n, public, size := u32(head[72:]), u32(head[76:]), u32(head[80:])
	require(n > public && size >= n && size <= 1<<20 && size&(size-1) == 0, "wrong zkey dimensions")
	k := &key{n: n, public: public, domain: fft.NewDomain(uint64(size)), shift: make([]fr.Element, size),
		alpha: g1(head[84:]), beta1: g1(head[148:]), beta2: g2(head[212:]),
		delta1: g1(head[468:]), delta2: g2(head[532:]),
		a: points(sec[5], n, 64, g1), b1: points(sec[6], n, 64, g1), b2: points(sec[7], n, 128, g2),
		c: points(sec[8], n-public-1, 64, g1), h: points(sec[9], size, 64, g1)}
	root, err := fr.Generator(uint64(2 * size))
	if err != nil {
		panic(err)
	}
	k.shift[0].SetOne()
	for i := 1; i < size; i++ {
		k.shift[i].Mul(&k.shift[i-1], &root)
	}
	block := sec[4]
	count := u32(block)
	require(len(block) == 4+44*count, "wrong QAP coefficient count")
	k.coef = make([]coefficient, count)
	rawOne := fr.Element{1}
	for i := range k.coef {
		b := block[4+44*i:]
		raw := fr.Element(limbs(b[12:]))
		entry := &k.coef[i]
		entry.matrix, entry.constraint, entry.wire = u32(b), u32(b[4:]), u32(b[8:])
		require(entry.matrix < 2 && entry.constraint < size && entry.wire < n, "wrong QAP position")
		// snarkjs writes coefficients as x R². Reduce once to x R for gnark's field representation.
		entry.value.Mul(&raw, &rawOne)
	}
	return k
}

func (k *key) odd(values []fr.Element) {
	k.domain.FFTInverse(values, fft.DIF, fft.WithNbTasks(1))
	fft.BitReverse(values)
	for i := range values {
		values[i].Mul(&values[i], &k.shift[i])
	}
	k.domain.FFT(values, fft.DIF, fft.WithNbTasks(1))
	fft.BitReverse(values)
}

func scalar(x *fr.Element) *big.Int { return x.BigInt(new(big.Int)) }

func qapProof(k *key, witness []byte) map[string]any {
	sec := sections(witness, "wtns", 2)
	hdr := sec[1]
	require(len(hdr) == 40 && u32(hdr) == 32 && littleInteger(hdr[4:36]).Cmp(fr.Modulus()) == 0 &&
		u32(hdr[36:]) == k.n && len(sec[2]) == 32*k.n, "mismatched witness")
	w := make([]fr.Element, k.n)
	for i := range w {
		w[i].SetBigInt(littleInteger(sec[2][32*i : 32*(i+1)]))
	}
	size := len(k.shift)
	abc := [3][]fr.Element{make([]fr.Element, size), make([]fr.Element, size), make([]fr.Element, size)}
	var product fr.Element
	for _, entry := range k.coef {
		product.Mul(&entry.value, &w[entry.wire])
		at := &abc[entry.matrix][entry.constraint]
		at.Add(at, &product)
	}
	for i := 0; i < size; i++ {
		abc[2][i].Mul(&abc[0][i], &abc[1][i])
	}
	for _, values := range abc {
		k.odd(values)
	}
	for i := 0; i < size; i++ {
		product.Mul(&abc[0][i], &abc[1][i])
		abc[2][i].Sub(&product, &abc[2][i])
	}
	msm := ecc.MultiExpConfig{NbTasks: 1}
	var a, b1, c, h, tmp bn254.G1Affine
	var b, tmp2 bn254.G2Affine
	if _, err := a.MultiExp(k.a, w, msm); err != nil {
		panic(err)
	}
	if _, err := b1.MultiExp(k.b1, w, msm); err != nil {
		panic(err)
	}
	if _, err := b.MultiExp(k.b2, w, msm); err != nil {
		panic(err)
	}
	if _, err := c.MultiExp(k.c, w[k.public+1:], msm); err != nil {
		panic(err)
	}
	if _, err := h.MultiExp(k.h, abc[2], msm); err != nil {
		panic(err)
	}
	var r, s, minusRS fr.Element
	if _, err := r.SetRandom(); err != nil {
		panic(err)
	}
	if _, err := s.SetRandom(); err != nil {
		panic(err)
	}
	minusRS.Mul(&r, &s).Neg(&minusRS)
	a.Add(&a, &k.alpha).Add(&a, tmp.ScalarMultiplication(&k.delta1, scalar(&r)))
	b.Add(&b, &k.beta2).Add(&b, tmp2.ScalarMultiplication(&k.delta2, scalar(&s)))
	b1.Add(&b1, &k.beta1).Add(&b1, tmp.ScalarMultiplication(&k.delta1, scalar(&s)))
	c.Add(&c, &h).Add(&c, tmp.ScalarMultiplication(&a, scalar(&s)))
	c.Add(&c, tmp.ScalarMultiplication(&b1, scalar(&r)))
	c.Add(&c, tmp.ScalarMultiplication(&k.delta1, scalar(&minusRS)))
	require(!a.IsInfinity() && !b.IsInfinity() && !c.IsInfinity(), "degenerate randomized proof")
	signals := make([]string, k.public)
	for i := range signals {
		signals[i] = w[i+1].String()
	}
	return map[string]any{"publicSignals": signals, "proof": map[string]any{
		"pi_a": []string{a.X.String(), a.Y.String(), "1"},
		"pi_b": [][]string{{b.X.A0.String(), b.X.A1.String()}, {b.Y.A0.String(), b.Y.A1.String()}, {"1", "0"}},
		"pi_c": []string{c.X.String(), c.Y.String(), "1"}, "protocol": "groth16", "curve": "bn128"}}
}

func main() {
	if len(os.Args) != 2 {
		fmt.Fprintln(os.Stderr, "usage: rn4prover <pinned zkey>")
		os.Exit(2)
	}
	k := readKey(os.Args[1])
	in := bufio.NewReaderSize(os.Stdin, 1<<20)
	out := json.NewEncoder(os.Stdout)
	var header [4]byte
	for {
		_, err := io.ReadFull(in, header[:])
		if errors.Is(err, io.EOF) {
			return
		}
		if err != nil {
			panic(err)
		}
		size := u32(header[:])
		require(size > 0 && size <= 1<<26, "bad witness frame")
		w := make([]byte, size)
		if _, err := io.ReadFull(in, w); err != nil {
			panic(err)
		}
		if err := out.Encode(qapProof(k, w)); err != nil {
			panic(err)
		}
	}
}
