pragma circom 2.1.0;

include "circomlib/circuits/poseidon.circom";
include "circomlib/circuits/bitify.circom";
include "circomlib/circuits/comparators.circom";

template Membership(depth) {
    signal input secret;
    signal input registrationSalt;
    signal input leafIndex;
    signal input siblings[depth];
    signal output root;

    component index = Num2Bits(depth);
    index.in <== leafIndex;
    component leaf = Poseidon(3);
    leaf.inputs[0] <== secret;
    leaf.inputs[1] <== registrationSalt;
    leaf.inputs[2] <== 101;
    signal nodes[depth + 1];
    nodes[0] <== leaf.out;
    component path[depth];
    signal swaps[depth];
    for (var i = 0; i < depth; i++) {
        path[i] = Poseidon(2);
        swaps[i] <== index.out[i] * (siblings[i] - nodes[i]);
        path[i].inputs[0] <== nodes[i] + swaps[i];
        path[i].inputs[1] <== siblings[i] - swaps[i];
        nodes[i + 1] <== path[i].out;
    }
    root <== nodes[depth];
}

// mode 0: aligned; 1: explicit sliding; 2: dyadic.
template Direct(logWindow, depth, mode) {
    var width = 1 << logWindow;
    var count = mode == 0 ? 1 : (mode == 1 ? width : logWindow + 1);
    signal input root;
    signal input timestamp;
    signal input scope;
    signal input message;
    signal input secret;
    signal input registrationSalt;
    signal input lane;
    signal input leafIndex;
    signal input siblings[depth];
    signal output tags[count];

    component member = Membership(depth);
    member.secret <== secret;
    member.registrationSalt <== registrationSalt;
    member.leafIndex <== leafIndex;
    for (var i = 0; i < depth; i++) member.siblings[i] <== siblings[i];
    root === member.root;

    component clock = Num2Bits(48);
    clock.in <== timestamp;
    component lanes = Num2Bits(3);
    lanes.in <== lane;
    component key = Poseidon(3);
    key.inputs[0] <== secret;
    key.inputs[1] <== scope;
    key.inputs[2] <== lane;

    var epoch = 0;
    for (var i = logWindow; i < 48; i++) epoch += clock.out[i] * (1 << (i - logWindow));
    signal labels[count];
    if (mode == 0) {
        labels[0] <== epoch;
    } else if (mode == 1) {
        for (var i = 0; i < count; i++) labels[i] <== timestamp + i;
    } else {
        labels[0] <== epoch * width * count;
        for (var i = 0; i < logWindow; i++) {
            var prefix = 0;
            for (var j = i + 1; j < logWindow; j++) prefix += clock.out[j] * (1 << j);
            labels[i + 1] <== ((epoch + clock.out[i]) * width + prefix) * count + i + 1;
        }
    }
    component tag[count];
    for (var i = 0; i < count; i++) {
        tag[i] = Poseidon(2);
        tag[i].inputs[0] <== key.out;
        tag[i].inputs[1] <== labels[i];
        tags[i] <== tag[i].out;
    }
    signal messageSquared <== message * message;
}

template Aggregate(logWindow, depth, digits, radix) {
    var count = 2 * digits;
    signal input root;
    signal input timestamp;
    signal input scope;
    signal input message;
    signal input commitment;
    signal input challenge;
    signal input response[count];
    signal input secret;
    signal input registrationSalt;
    signal input lane;
    signal input leafIndex;
    signal input siblings[depth];
    signal input maskSalt;
    signal input masks[count];

    component member = Membership(depth);
    member.secret <== secret;
    member.registrationSalt <== registrationSalt;
    member.leafIndex <== leafIndex;
    for (var i = 0; i < depth; i++) member.siblings[i] <== siblings[i];
    root === member.root;
    component clock = Num2Bits(48);
    clock.in <== timestamp;
    component lanes = Num2Bits(3);
    lanes.in <== lane;
    signal challengeInverse <-- 1 / challenge;
    challengeInverse * challenge === 1;

    var epoch = 0;
    var offset = 0;
    for (var i = 0; i < logWindow; i++) offset += clock.out[i] * (1 << i);
    for (var i = logWindow; i < 48; i++) epoch += clock.out[i] * (1 << (i - logWindow));
    signal digit[digits];
    signal prefix[digits + 1];
    prefix[0] <== 0;
    component digitRange[digits];
    var place = radix ** (digits - 1);
    for (var i = 0; i < digits; i++) {
        digit[i] <-- (offset \ place) % radix;
        digitRange[i] = LessThan(logWindow + 1);
        digitRange[i].in[0] <== digit[i];
        digitRange[i].in[1] <== radix;
        digitRange[i].out === 1;
        // Separate bit decomposition rules out a large field representative of a negative digit.
        prefix[i + 1] <== radix * prefix[i] + digit[i];
        place = place \ radix;
    }
    component digitBits[digits];
    for (var i = 0; i < digits; i++) {
        digitBits[i] = Num2Bits(logWindow + 1);
        digitBits[i].in <== digit[i];
    }
    prefix[digits] === offset;

    component opening = Poseidon(count + 4);
    opening.inputs[0] <== maskSalt;
    opening.inputs[1] <== secret;
    opening.inputs[2] <== lane;
    for (var i = 0; i < count; i++) opening.inputs[3 + i] <== masks[i];
    opening.inputs[count + 3] <== 102;
    commitment === opening.out;

    component key = Poseidon(3);
    key.inputs[0] <== secret;
    key.inputs[1] <== scope;
    key.inputs[2] <== lane;
    component exponent[count];
    signal inverse[count];
    signal weights[count];
    weights[0] <== challenge;
    for (var i = 1; i < count; i++) weights[i] <== weights[i - 1] * challenge;
    for (var i = 0; i < count; i++) {
        var layer = i \ 2;
        exponent[i] = Poseidon(4);
        exponent[i].inputs[0] <== key.out;
        exponent[i].inputs[1] <== epoch + 1 - (i % 2);
        exponent[i].inputs[2] <== layer;
        exponent[i].inputs[3] <== prefix[layer];
        inverse[i] <-- 1 / exponent[i].out;
        inverse[i] * exponent[i].out === 1;
        response[i] === masks[i] + weights[i] * exponent[i].out;
    }
    signal messageSquared <== message * message;
}
