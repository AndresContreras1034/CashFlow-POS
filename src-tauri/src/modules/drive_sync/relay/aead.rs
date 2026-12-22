//! ChaCha20-Poly1305 (RFC 8439) para el sobre cifrado del relé.
//!
//! Escrito aquí, sin dependencias nuevas (el equipo de desarrollo no descarga paquetes). Se
//! comprueba con los vectores de la propia RFC 8439 (§2.3.2, §2.5.2 y §2.8.2) y con el sobre de
//! `docs/vectors.json` del relé. Cuando haya acceso a crates.io conviene cambiarlo por el paquete
//! `chacha20poly1305` de RustCrypto: la interfaz (`seal` / `open`) es la misma.

const TAG_LEN: usize = 16;

fn quarter(state: &mut [u32; 16], a: usize, b: usize, c: usize, d: usize) {
    state[a] = state[a].wrapping_add(state[b]);
    state[d] = (state[d] ^ state[a]).rotate_left(16);
    state[c] = state[c].wrapping_add(state[d]);
    state[b] = (state[b] ^ state[c]).rotate_left(12);
    state[a] = state[a].wrapping_add(state[b]);
    state[d] = (state[d] ^ state[a]).rotate_left(8);
    state[c] = state[c].wrapping_add(state[d]);
    state[b] = (state[b] ^ state[c]).rotate_left(7);
}

fn le32(bytes: &[u8]) -> u32 {
    u32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]])
}

fn chacha_block(key: &[u8; 32], counter: u32, nonce: &[u8; 12]) -> [u8; 64] {
    let mut state = [0u32; 16];
    state[..4].copy_from_slice(&[0x6170_7865, 0x3320_646e, 0x7962_2d32, 0x6b20_6574]);
    for i in 0..8 {
        state[4 + i] = le32(&key[i * 4..]);
    }
    state[12] = counter;
    for i in 0..3 {
        state[13 + i] = le32(&nonce[i * 4..]);
    }
    let initial = state;
    for _ in 0..10 {
        quarter(&mut state, 0, 4, 8, 12);
        quarter(&mut state, 1, 5, 9, 13);
        quarter(&mut state, 2, 6, 10, 14);
        quarter(&mut state, 3, 7, 11, 15);
        quarter(&mut state, 0, 5, 10, 15);
        quarter(&mut state, 1, 6, 11, 12);
        quarter(&mut state, 2, 7, 8, 13);
        quarter(&mut state, 3, 4, 9, 14);
    }
    let mut out = [0u8; 64];
    for i in 0..16 {
        out[i * 4..i * 4 + 4].copy_from_slice(&state[i].wrapping_add(initial[i]).to_le_bytes());
    }
    out
}

fn chacha_xor(key: &[u8; 32], first_counter: u32, nonce: &[u8; 12], data: &mut [u8]) {
    for (index, chunk) in data.chunks_mut(64).enumerate() {
        let block = chacha_block(key, first_counter.wrapping_add(index as u32), nonce);
        for (byte, mask) in chunk.iter_mut().zip(block) {
            *byte ^= mask;
        }
    }
}

/// Poly1305 con limbos de 26 bits (misma estructura que «poly1305-donna-32»).
fn poly1305(key: &[u8; 32], message: &[u8]) -> [u8; 16] {
    const MASK: u64 = 0x3ff_ffff;
    let t = |i: usize| u64::from(le32(&key[i * 4..]));
    let r0 = t(0) & 0x3ff_ffff;
    let r1 = ((t(0) >> 26) | (t(1) << 6)) & 0x3ff_ff03;
    let r2 = ((t(1) >> 20) | (t(2) << 12)) & 0x3ff_c0ff;
    let r3 = ((t(2) >> 14) | (t(3) << 18)) & 0x3f0_3fff;
    let r4 = (t(3) >> 8) & 0x00f_ffff;
    let (s1, s2, s3, s4) = (r1 * 5, r2 * 5, r3 * 5, r4 * 5);
    let (mut h0, mut h1, mut h2, mut h3, mut h4) = (0u64, 0u64, 0u64, 0u64, 0u64);

    for chunk in message.chunks(16) {
        let mut block = [0u8; 16];
        block[..chunk.len()].copy_from_slice(chunk);
        let hibit = if chunk.len() == 16 {
            1u64 << 24
        } else {
            block[chunk.len()] = 1;
            0
        };
        let m = |i: usize| u64::from(le32(&block[i * 4..]));
        h0 += m(0) & MASK;
        h1 += ((m(0) >> 26) | (m(1) << 6)) & MASK;
        h2 += ((m(1) >> 20) | (m(2) << 12)) & MASK;
        h3 += ((m(2) >> 14) | (m(3) << 18)) & MASK;
        h4 += (m(3) >> 8) | hibit;

        let d0 = h0 * r0 + h1 * s4 + h2 * s3 + h3 * s2 + h4 * s1;
        let mut d1 = h0 * r1 + h1 * r0 + h2 * s4 + h3 * s3 + h4 * s2;
        let mut d2 = h0 * r2 + h1 * r1 + h2 * r0 + h3 * s4 + h4 * s3;
        let mut d3 = h0 * r3 + h1 * r2 + h2 * r1 + h3 * r0 + h4 * s4;
        let mut d4 = h0 * r4 + h1 * r3 + h2 * r2 + h3 * r1 + h4 * r0;

        let mut c = d0 >> 26;
        h0 = d0 & MASK;
        d1 += c;
        c = d1 >> 26;
        h1 = d1 & MASK;
        d2 += c;
        c = d2 >> 26;
        h2 = d2 & MASK;
        d3 += c;
        c = d3 >> 26;
        h3 = d3 & MASK;
        d4 += c;
        c = d4 >> 26;
        h4 = d4 & MASK;
        h0 += c * 5;
        c = h0 >> 26;
        h0 &= MASK;
        h1 += c;
    }

    // Reducción final completa.
    let mut c = h1 >> 26;
    h1 &= MASK;
    h2 += c;
    c = h2 >> 26;
    h2 &= MASK;
    h3 += c;
    c = h3 >> 26;
    h3 &= MASK;
    h4 += c;
    c = h4 >> 26;
    h4 &= MASK;
    h0 += c * 5;
    c = h0 >> 26;
    h0 &= MASK;
    h1 += c;

    let mut g0 = h0 + 5;
    c = g0 >> 26;
    g0 &= MASK;
    let mut g1 = h1 + c;
    c = g1 >> 26;
    g1 &= MASK;
    let mut g2 = h2 + c;
    c = g2 >> 26;
    g2 &= MASK;
    let mut g3 = h3 + c;
    c = g3 >> 26;
    g3 &= MASK;
    let g4 = (h4 + c).wrapping_sub(1 << 26);

    // Si h < p, g4 «es negativo»: se queda h; si no, se usa g.
    let use_g = (g4 >> 63).wrapping_sub(1);
    let keep_h = !use_g;
    h0 = (h0 & keep_h) | (g0 & use_g);
    h1 = (h1 & keep_h) | (g1 & use_g);
    h2 = (h2 & keep_h) | (g2 & use_g);
    h3 = (h3 & keep_h) | (g3 & use_g);
    h4 = (h4 & keep_h) | (g4 & use_g);

    let f0 = (h0 | (h1 << 26)) & 0xffff_ffff;
    let f1 = ((h1 >> 6) | (h2 << 20)) & 0xffff_ffff;
    let f2 = ((h2 >> 12) | (h3 << 14)) & 0xffff_ffff;
    let f3 = ((h3 >> 18) | (h4 << 8)) & 0xffff_ffff;

    let mut tag = [0u8; 16];
    let mut carry = 0u64;
    for (i, f) in [f0, f1, f2, f3].into_iter().enumerate() {
        let sum = f + u64::from(le32(&key[16 + i * 4..])) + carry;
        tag[i * 4..i * 4 + 4].copy_from_slice(&(sum as u32).to_le_bytes());
        carry = sum >> 32;
    }
    tag
}

fn mac_input(aad: &[u8], ciphertext: &[u8]) -> Vec<u8> {
    let pad = |len: usize| (16 - len % 16) % 16;
    let mut data = Vec::with_capacity(aad.len() + ciphertext.len() + 48);
    data.extend_from_slice(aad);
    data.resize(data.len() + pad(aad.len()), 0);
    data.extend_from_slice(ciphertext);
    data.resize(data.len() + pad(ciphertext.len()), 0);
    data.extend_from_slice(&(aad.len() as u64).to_le_bytes());
    data.extend_from_slice(&(ciphertext.len() as u64).to_le_bytes());
    data
}

fn one_time_key(key: &[u8; 32], nonce: &[u8; 12]) -> [u8; 32] {
    let block = chacha_block(key, 0, nonce);
    let mut out = [0u8; 32];
    out.copy_from_slice(&block[..32]);
    out
}

/// Cifra y devuelve `texto cifrado ‖ etiqueta (16 bytes)`.
pub fn seal(key: &[u8; 32], nonce: &[u8; 12], aad: &[u8], plaintext: &[u8]) -> Vec<u8> {
    let mut out = plaintext.to_vec();
    chacha_xor(key, 1, nonce, &mut out);
    let tag = poly1305(&one_time_key(key, nonce), &mac_input(aad, &out));
    out.extend_from_slice(&tag);
    out
}

/// Verifica la etiqueta (en tiempo constante) y descifra; `None` si no coincide.
pub fn open(key: &[u8; 32], nonce: &[u8; 12], aad: &[u8], sealed: &[u8]) -> Option<Vec<u8>> {
    if sealed.len() < TAG_LEN {
        return None;
    }
    let (ciphertext, tag) = sealed.split_at(sealed.len() - TAG_LEN);
    let expected = poly1305(&one_time_key(key, nonce), &mac_input(aad, ciphertext));
    let diff = expected.iter().zip(tag).fold(0u8, |acc, (a, b)| acc | (a ^ b));
    if diff != 0 {
        return None;
    }
    let mut out = ciphertext.to_vec();
    chacha_xor(key, 1, nonce, &mut out);
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn unhex(text: &str) -> Vec<u8> {
        hex::decode(text.split_whitespace().collect::<String>()).unwrap()
    }

    #[test]
    fn bloque_chacha20_de_la_rfc_8439() {
        // §2.3.2
        let key: [u8; 32] = core::array::from_fn(|i| i as u8);
        let nonce: [u8; 12] = unhex("00 00 00 09 00 00 00 4a 00 00 00 00").try_into().unwrap();
        let block = chacha_block(&key, 1, &nonce);
        assert_eq!(
            hex::encode(&block[..16]),
            "10f1e7e4d13b5915500fdd1fa32071c4"
        );
        assert_eq!(hex::encode(&block[48..]), "b5129cd1de164eb9cbd083e8a2503c4e");
    }

    #[test]
    fn poly1305_de_la_rfc_8439() {
        // §2.5.2
        let key: [u8; 32] = unhex("85d6be7857556d337f4452fe42d506a8 0103808afb0db2fd4abff6af4149f51b")
            .try_into()
            .unwrap();
        let tag = poly1305(&key, b"Cryptographic Forum Research Group");
        assert_eq!(hex::encode(tag), "a8061dc1305136c6c22b8baf0c0127a9");
    }

    #[test]
    fn aead_de_la_rfc_8439() {
        // §2.8.2
        let key: [u8; 32] = core::array::from_fn(|i| 0x80 + i as u8);
        let nonce: [u8; 12] = unhex("07 00 00 00 40 41 42 43 44 45 46 47").try_into().unwrap();
        let aad = unhex("50 51 52 53 c0 c1 c2 c3 c4 c5 c6 c7");
        let plain = b"Ladies and Gentlemen of the class of '99: If I could offer you only one tip for the future, sunscreen would be it.";
        let sealed = seal(&key, &nonce, &aad, plain);
        assert_eq!(hex::encode(&sealed[sealed.len() - 16..]), "1ae10b594f09e26a7e902ecbd0600691");
        assert_eq!(
            hex::encode(&sealed[..16]),
            "d31a8d34648e60db7b86afbc53ef7ec2"
        );
        assert_eq!(open(&key, &nonce, &aad, &sealed).as_deref(), Some(&plain[..]));
    }

    #[test]
    fn un_solo_bit_cambiado_se_rechaza() {
        let key = [7u8; 32];
        let nonce = [9u8; 12];
        let sealed = seal(&key, &nonce, b"aad", b"hola");
        assert!(open(&key, &nonce, b"aad", &sealed).is_some());
        assert!(open(&key, &nonce, b"aae", &sealed).is_none());
        let mut bad = sealed.clone();
        bad[0] ^= 1;
        assert!(open(&key, &nonce, b"aad", &bad).is_none());
        bad = sealed;
        let last = bad.len() - 1;
        bad[last] ^= 0x80;
        assert!(open(&key, &nonce, b"aad", &bad).is_none());
        assert!(open(&key, &nonce, b"aad", &[0u8; 5]).is_none());
        // Mensaje vacío.
        let empty = seal(&key, &nonce, b"", b"");
        assert_eq!(empty.len(), 16);
        assert_eq!(open(&key, &nonce, b"", &empty), Some(Vec::new()));
    }
}
